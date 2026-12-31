package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
)

// Config is what the endpoint advertises and how long it holds a station that has not connected.
type Config struct {
	// PublicIP is the router's public address, advertised on the one port. Empty advertises none.
	PublicIP string
	// LANIP is this computer's address on the home network. In a container the endpoint's own
	// interface address is the container's, which nothing outside can reach.
	LANIP string
	// OmitUDP leaves every UDP candidate out of the answer, so a station has to join over TCP.
	OmitUDP bool
	// MaxPending is how many sessions may wait for their data channel to open at once.
	MaxPending int
	// PendingTimeout is how long a session may wait for its data channel to open.
	PendingTimeout time.Duration
	// ReachDelay is how long after an offer a session that has heard nothing from its station is logged as unreachable.
	ReachDelay time.Duration
	// MaxBuffered is how many bytes may wait to go out to one station before it is dropped.
	MaxBuffered uint64
	// TabPingInterval is how often the endpoint pings the main screen's socket.
	TabPingInterval time.Duration
	// TabTimeout is how long the socket may go without a frame from the main screen's page before it is taken as gone. Pongs do not count: the browser answers pings while the page's scripts are stopped.
	TabTimeout time.Duration
	// HeartbeatInterval is how often a live bridge logs what each of its legs carried.
	HeartbeatInterval time.Duration
	// includeLoopback lets the endpoint answer on 127.0.0.1, which only a test needs.
	includeLoopback bool
}

const (
	defaultMaxPending     = 8
	defaultPendingTimeout = 15 * time.Second
	defaultReachDelay     = 5 * time.Second
	defaultMaxBuffered    = 4 << 20
	defaultTabPing        = 5 * time.Second
	defaultTabTimeout     = 15 * time.Second
	defaultHeartbeat      = time.Second
)

// controlFrame is every text frame on the control socket, in both directions.
type controlFrame struct {
	Type string `json:"type"`
	Sid  uint32 `json:"sid,omitempty"`
	// Bid names a media bridge, on bridge frames only.
	Bid    uint32 `json:"bid,omitempty"`
	PeerID string `json:"peerId,omitempty"`
	SDP    string `json:"sdp,omitempty"`
	Reason string `json:"reason,omitempty"`
	// Path is "lan" or "internet" on an open frame: where the station's address is.
	Path string `json:"path,omitempty"`
	// Status only.
	PublicIP string `json:"publicIp,omitempty"`
	Port     int    `json:"port,omitempty"`
	// Bytes is how much waits to go out to the station, on a queued frame only.
	Bytes *uint64 `json:"bytes,omitempty"`
	// Taken, on a queued frame, is every byte of the station's messages the endpoint has taken from the tab, counted before Bytes was measured.
	Taken *uint64 `json:"taken,omitempty"`
	// Ahead, on the status frame, says the endpoint reads aheadBit on a data frame's session id.
	Ahead bool `json:"ahead,omitempty"`
}

/*
aheadBit set in a data frame's session id asks for the frame to go to the station ahead of
everything already waiting for it, media and messages. The main screen sets it on its heartbeat,
so a station on a full link still hears that the main screen is there. Session ids never reach it.
*/
const aheadBit = 1 << 31

// queueReportInterval is how often the tab is told of a change in what waits to go out to each station.
const queueReportInterval = 500 * time.Millisecond

type session struct {
	sid uint32
	// tab is the main screen that offered the session, the only one told anything about it.
	tab    *tab
	peerID string
	pc     *webrtc.PeerConnection
	dc     *webrtc.DataChannel
	open   bool
	timer  *time.Timer
	// link paces everything sent to the station, its data channel and its bridges' media.
	link *stationLink
	// announced tells the tab the station is open, once, before any of its messages.
	announced sync.Once
	// reported is the queue last reported to the tab, which starts at nothing.
	reported uint64
	// taken counts the bytes of every message frame queued for the station, the ahead ones apart.
	taken atomic.Uint64
	// reportedTaken is taken as last reported to the tab.
	reportedTaken uint64
}

// tab is the main screen's control socket. Writes are serialised because gorilla allows one writer.
type tab struct {
	conn *websocket.Conn
	mu   sync.Mutex
	// stopPings ends the tab's ping loop; set once the tab holds the endpoint.
	stopPings func()
}

func (t *tab) write(kind int, data []byte) {
	t.mu.Lock()
	defer t.mu.Unlock()
	_ = t.conn.WriteMessage(kind, data)
}

func (t *tab) send(f controlFrame) {
	data, _ := json.Marshal(f)
	t.write(websocket.TextMessage, data)
}

/*
Endpoint terminates every internet station's WebRTC connection on one UDP port and the
same TCP port number, and passes each station's data channel messages to the main screen
tab over one control WebSocket. A station is never admitted from the open port: the endpoint
only builds a peer connection for an offer the tab sent, so the only STUN it answers carries
the ICE credentials of an answer the tab asked for.

Data frames on the control socket are binary: a 4-byte big-endian session id, then the exact
bytes the station's data channel carried. The endpoint never reads the payload.
*/
type Endpoint struct {
	cfg      Config
	api      *webrtc.API
	port     int
	udp      net.PacketConn
	tcp      net.Listener
	upgrader websocket.Upgrader

	mu       sync.Mutex
	tab      *tab
	sessions map[uint32]*session
	bridges  map[uint32]*bridge
	// bridgeSerial counts the bridges ever opened on this endpoint.
	bridgeSerial uint32
	// closing is set once Close has begun, and beats counts the bridges' heartbeat goroutines still running, which Close waits for.
	closing bool
	beats   sync.WaitGroup
}

// New builds an endpoint on an already-bound UDP socket and TCP listener with the same port number.
func New(cfg Config, udp net.PacketConn, tcp net.Listener) (*Endpoint, error) {
	if cfg.MaxPending == 0 {
		cfg.MaxPending = defaultMaxPending
	}
	if cfg.PendingTimeout == 0 {
		cfg.PendingTimeout = defaultPendingTimeout
	}
	if cfg.ReachDelay == 0 {
		cfg.ReachDelay = defaultReachDelay
	}
	if cfg.TabPingInterval == 0 {
		cfg.TabPingInterval = defaultTabPing
	}
	if cfg.TabTimeout == 0 {
		cfg.TabTimeout = defaultTabTimeout
	}
	if cfg.HeartbeatInterval == 0 {
		cfg.HeartbeatInterval = defaultHeartbeat
	}
	if cfg.MaxBuffered == 0 {
		cfg.MaxBuffered = defaultMaxBuffered
	}
	se := webrtc.SettingEngine{}
	se.SetICEUDPMux(webrtc.NewICEUDPMux(nil, newBoundedWriteConn(udp)))
	se.SetICETCPMux(webrtc.NewICETCPMux(nil, tcp, 8))
	se.SetNetworkTypes([]webrtc.NetworkType{
		webrtc.NetworkTypeUDP4, webrtc.NetworkTypeUDP6,
		webrtc.NetworkTypeTCP4, webrtc.NetworkTypeTCP6,
	})
	// A closed tab or a phone that walks out of signal is noticed in seconds rather than half a minute.
	se.SetIncludeLoopbackCandidate(cfg.includeLoopback)
	se.SetICETimeouts(5*time.Second, 10*time.Second, 2*time.Second)
	return &Endpoint{
		cfg:      cfg,
		api:      webrtc.NewAPI(webrtc.WithSettingEngine(se)),
		port:     udp.LocalAddr().(*net.UDPAddr).Port,
		udp:      udp,
		tcp:      tcp,
		sessions: map[uint32]*session{},
		bridges:  map[uint32]*bridge{},
		// fromThisComputer has already checked the page's origin.
		upgrader: websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }},
	}, nil
}

// Handler serves the control socket at /stations.
func (e *Endpoint) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/stations", func(w http.ResponseWriter, r *http.Request) {
		if !fromThisComputer(r) {
			refuseControl(w)
			return
		}
		conn, err := e.upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		e.serveTab(&tab{conn: conn})
	})
	return mux
}

// Close drops the tab and every station, then the sockets.
func (e *Endpoint) Close() {
	e.mu.Lock()
	t := e.tab
	e.tab = nil
	e.closing = true
	sessions, bridges := e.takeAll()
	e.mu.Unlock()
	if t != nil {
		t.conn.Close()
	}
	closeAll(sessions, bridges)
	e.beats.Wait()
	e.udp.Close()
	e.tcp.Close()
}

// serveTab holds the endpoint for one main screen. A second main screen is told "busy" and
// closed, because two would take it from each other in turn and drop every station each time.
// A main screen that stops answering pings is dropped, so a dead one cannot hold it.
func (e *Endpoint) serveTab(t *tab) {
	e.mu.Lock()
	if e.tab != nil {
		e.mu.Unlock()
		log.Printf("a second host connected while one is open, refusing it")
		busy, _ := json.Marshal(controlFrame{Type: "busy"})
		t.write(websocket.TextMessage, busy)
		t.conn.Close()
		return
	}
	e.tab = t
	e.mu.Unlock()
	log.Printf("host connected; stations are offered %s", advertised(e.cfg.PublicIP, e.cfg.LANIP, e.port, e.cfg.OmitUDP))
	e.keepAlive(t)
	defer t.stopPings()
	status, _ := json.Marshal(controlFrame{Type: "status", PublicIP: e.cfg.PublicIP, Port: e.port, Ahead: true})
	t.write(websocket.TextMessage, status)

	stopReports := make(chan struct{})
	defer close(stopReports)
	go e.reportQueues(stopReports)

	var readErr error
	for {
		kind, msg, err := t.conn.ReadMessage()
		if err != nil {
			readErr = err
			break
		}
		e.extendTab(t)
		if kind == websocket.BinaryMessage {
			e.forward(msg)
			continue
		}
		var f controlFrame
		if json.Unmarshal(msg, &f) != nil {
			continue
		}
		switch f.Type {
		case "offer":
			go e.offer(t, f)
		case "close":
			e.drop(f.Sid, "")
		case "bridge":
			go e.bridgeOffer(t, f)
		case "bridge-answer":
			go e.bridgeAnswer(t, f)
		case "bridge-close":
			e.dropBridge(f.Bid, "")
		}
	}

	// The stations leave under the same lock as the tab, so the next main screen never finds them.
	e.mu.Lock()
	if e.tab != t {
		e.mu.Unlock()
		return
	}
	e.tab = nil
	sessions, bridges := e.takeAll()
	e.mu.Unlock()
	log.Printf("host left (%v), dropping %d stations", readErr, len(sessions))
	closeAll(sessions, bridges)
}

// keepAlive pings the tab so a dead network path shows up as a write failure, and starts the
// read deadline that serveTab's loop extends on every frame the page sends. The socket ends once
// the page has sent nothing for TabTimeout, which makes the read loop return.
func (e *Endpoint) keepAlive(t *tab) {
	e.extendTab(t)
	done := make(chan struct{})
	t.stopPings = func() { close(done) }
	go func() {
		ticker := time.NewTicker(e.cfg.TabPingInterval)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				_ = t.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second))
			}
		}
	}()
}

func (e *Endpoint) extendTab(t *tab) {
	_ = t.conn.SetReadDeadline(time.Now().Add(e.cfg.TabTimeout))
}

// reportQueues tells the tab, every queueReportInterval until stop closes, of each open station whose queue changed since its last report, so the main screen can slow a station before forward drops it.
func (e *Endpoint) reportQueues(stop <-chan struct{}) {
	ticker := time.NewTicker(queueReportInterval)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
		}
		changed := map[*session]controlFrame{}
		e.mu.Lock()
		for sid, s := range e.sessions {
			if !s.open || s.dc == nil {
				continue
			}
			taken := s.taken.Load()
			bytes := s.dc.BufferedAmount() + s.link.held()
			if bytes == s.reported && taken == s.reportedTaken {
				continue
			}
			s.reported = bytes
			s.reportedTaken = taken
			changed[s] = controlFrame{Type: "queued", Sid: sid, Bytes: &bytes, Taken: &taken}
		}
		e.mu.Unlock()
		for s, f := range changed {
			s.tab.send(f)
		}
	}
}

func (e *Endpoint) offer(t *tab, f controlFrame) {
	refuse := func(reason string) { t.send(controlFrame{Type: "close", Sid: f.Sid, Reason: reason}) }

	e.mu.Lock()
	if e.tab != t {
		e.mu.Unlock()
		return
	}
	if _, taken := e.sessions[f.Sid]; taken {
		e.mu.Unlock()
		refuse("sid in use")
		return
	}
	pending := 0
	for _, s := range e.sessions {
		if !s.open {
			pending++
		}
	}
	if pending >= e.cfg.MaxPending {
		e.mu.Unlock()
		refuse("busy")
		return
	}
	pc, err := e.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		e.mu.Unlock()
		refuse(err.Error())
		return
	}
	s := &session{sid: f.Sid, tab: t, peerID: f.PeerID, pc: pc, link: newStationLink(f.Sid)}
	e.sessions[f.Sid] = s
	s.timer = time.AfterFunc(e.cfg.PendingTimeout, func() { e.dropSession(s, "timeout") })
	e.mu.Unlock()

	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed {
			e.dropSession(s, state.String())
		}
	})
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		e.mu.Lock()
		if e.sessions[s.sid] != s || s.dc != nil {
			e.mu.Unlock()
			return
		}
		s.dc = dc
		e.mu.Unlock()
		s.link.attach(dc)
		/* Pion runs the open handler on a goroutine of its own while the read
		   loop is already delivering, so a station's first message can arrive
		   before it. Whichever comes first announces the station, and the
		   message waits for that. */
		announce := func() {
			s.announced.Do(func() {
				e.mu.Lock()
				s.open = true
				s.timer.Stop()
				e.mu.Unlock()
				log.Printf("station %s joined as session %d", s.peerID, s.sid)
				s.tab.send(controlFrame{Type: "open", Sid: s.sid, Path: pathOf(pc)})
			})
		}
		dc.OnOpen(announce)
		dc.OnMessage(func(m webrtc.DataChannelMessage) {
			announce()
			frame := make([]byte, 4+len(m.Data))
			binary.BigEndian.PutUint32(frame, s.sid)
			copy(frame[4:], m.Data)
			s.tab.write(websocket.BinaryMessage, frame)
		})
		dc.OnClose(func() { e.dropSession(s, "closed") })
	})

	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: f.SDP}); err != nil {
		e.dropSession(s, "bad offer")
		return
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		e.dropSession(s, "bad offer")
		return
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		e.dropSession(s, err.Error())
		return
	}
	<-gathered
	sdp := withCandidates(pc.LocalDescription().SDP, e.cfg.PublicIP, e.cfg.LANIP, e.port, e.cfg.OmitUDP)
	s.tab.send(controlFrame{Type: "answer", Sid: s.sid, SDP: sdp})
	log.Printf("station %s offered as session %d with %s, answered with %s", s.peerID, s.sid, offeredCandidates(f.SDP), advertised(e.cfg.PublicIP, e.cfg.LANIP, e.port, e.cfg.OmitUDP))
	time.AfterFunc(e.cfg.ReachDelay, func() { e.checkReach(s) })
}

func (e *Endpoint) forward(frame []byte) {
	if len(frame) < 4 {
		return
	}
	sid := binary.BigEndian.Uint32(frame)
	ahead := sid&aheadBit != 0
	sid &^= aheadBit
	e.mu.Lock()
	s := e.sessions[sid]
	e.mu.Unlock()
	if s == nil || !s.open {
		return
	}
	if ahead {
		s.link.sendAhead(frame[4:])
		return
	}
	if s.dc.BufferedAmount()+s.link.held() > e.cfg.MaxBuffered {
		e.dropSession(s, "too far behind")
		return
	}
	s.link.send(frame[4:])
	s.taken.Add(uint64(len(frame) - 4))
}

// closeDrained gives what the station has already been sent a moment to go out before the connection closes.
func closeDrained(pc *webrtc.PeerConnection, dc *webrtc.DataChannel, link *stationLink) {
	for i := 0; i < 100 && (link.held() > 0 || (dc != nil && dc.BufferedAmount() > 0)); i++ {
		time.Sleep(10 * time.Millisecond)
	}
	link.close()
	pc.Close()
}

// drop closes whichever session holds sid, as dropSession does.
func (e *Endpoint) drop(sid uint32, reason string) {
	e.mu.Lock()
	s := e.sessions[sid]
	e.mu.Unlock()
	if s != nil {
		e.dropSession(s, reason)
	}
}

/*
dropSession closes one session and tells its tab, unless the tab asked for it (reason empty).
A main screen restarts its session ids at 1 each time it loads, so a connection callback names
its session and not the id, which may by then belong to a later main screen's station.
*/
func (e *Endpoint) dropSession(s *session, reason string) {
	e.mu.Lock()
	if e.sessions[s.sid] != s {
		e.mu.Unlock()
		return
	}
	delete(e.sessions, s.sid)
	dc, open := s.dc, s.open
	e.mu.Unlock()
	s.timer.Stop()
	go func() {
		logDrop(s, open, reason)
		closeDrained(s.pc, dc, s.link)
	}()
	if reason != "" {
		s.tab.send(controlFrame{Type: "close", Sid: s.sid, Reason: reason})
	}
	e.dropBridgesOf(s)
}

// takeAll removes every session and bridge from the endpoint and returns them. The caller holds e.mu.
func (e *Endpoint) takeAll() (map[uint32]*session, map[uint32]*bridge) {
	sessions, bridges := e.sessions, e.bridges
	e.sessions = map[uint32]*session{}
	e.bridges = map[uint32]*bridge{}
	return sessions, bridges
}

func closeAll(sessions map[uint32]*session, bridges map[uint32]*bridge) {
	for _, b := range bridges {
		log.Printf("bridge %d closed: the host left", b.serial)
		b.shutdown()
	}
	for _, s := range sessions {
		s.timer.Stop()
		s.link.close()
		go s.pc.Close()
	}
}

// pathOf says whether the station's side of the selected pair is on a private network or the internet.
func pathOf(pc *webrtc.PeerConnection) string {
	pair, err := pc.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || pair == nil {
		return ""
	}
	ip := net.ParseIP(pair.Remote.Address)
	if ip == nil {
		return ""
	}
	if ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
		return "lan"
	}
	return "internet"
}

var ufragLine = regexp.MustCompile(`a=ice-ufrag:(\S+)`)

/*
withCandidates adds the router's public address and the computer's LAN address on the one
port to an answer, for UDP and TCP. Pion's own candidates name only the addresses its sockets
can see, which in a container is the container's, and Pion's NAT 1:1 setting advertises a
random port when the sockets are muxed, so the lines are written by hand.
*/
func withCandidates(sdp, publicIP, lanIP string, port int, omitUDP bool) string {
	ufrag := ""
	if m := ufragLine.FindStringSubmatch(sdp); m != nil {
		ufrag = " ufrag " + m[1]
	}
	var add strings.Builder
	line := func(foundation, proto string, priority uint32, ip, rest string) {
		fmt.Fprintf(&add, "a=candidate:%s 1 %s %d %s %d %s%s\r\n", foundation, proto, priority, ip, port, rest, ufrag)
	}
	if publicIP != "" {
		if !omitUDP {
			line("9001", "udp", 1694498815, publicIP, fmt.Sprintf("typ srflx raddr 0.0.0.0 rport %d", port))
		}
		line("9002", "tcp", 1518280447, publicIP, fmt.Sprintf("typ srflx raddr 0.0.0.0 rport %d tcptype passive", port))
	}
	if lanIP != "" {
		if !omitUDP {
			line("9003", "udp", 2130706430, lanIP, "typ host")
		}
		line("9004", "tcp", 1671430142, lanIP, "typ host tcptype passive")
	}

	var out strings.Builder
	for _, l := range strings.SplitAfter(sdp, "\r\n") {
		if omitUDP && strings.HasPrefix(l, "a=candidate:") && strings.Contains(strings.ToLower(l), " udp ") {
			continue
		}
		if strings.HasPrefix(l, "a=end-of-candidates") {
			out.WriteString(add.String())
		}
		out.WriteString(l)
	}
	return out.String()
}
