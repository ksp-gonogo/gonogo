package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
)

const wait = 10 * time.Second

// listenSharedPort opens a UDP socket on an ephemeral port and a TCP listener
// on the same number. The TCP half can already be taken by another process, so
// a failed bind retries with a fresh UDP port.
func listenSharedPort(t *testing.T) (*net.UDPConn, net.Listener) {
	t.Helper()
	var lastErr error
	for range 50 {
		udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
		if err != nil {
			t.Fatal(err)
		}
		tcp, err := net.Listen("tcp4", udp.LocalAddr().String())
		if err == nil {
			return udp, tcp
		}
		lastErr = err
		udp.Close()
	}
	t.Fatal(lastErr)
	return nil, nil
}

func startEndpoint(t *testing.T, cfg Config) (*Endpoint, string) {
	t.Helper()
	udp, tcp := listenSharedPort(t)
	cfg.LANIP = "127.0.0.1"
	cfg.includeLoopback = true
	e, err := New(cfg, udp, tcp)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(e.Handler())
	t.Cleanup(func() {
		srv.Close()
		e.Close()
	})
	return e, "ws" + strings.TrimPrefix(srv.URL, "http") + "/stations"
}

type fakeTab struct {
	t    *testing.T
	conn *websocket.Conn
	text chan map[string]any
	// queued holds queue reports, apart from every other control frame.
	queued chan map[string]any
	data   chan []byte
	// order names every frame as it arrives: its control type, or "data".
	order chan string
	done  chan struct{}
}

func dialTab(t *testing.T, url string) *fakeTab {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	tb := &fakeTab{t: t, conn: conn, text: make(chan map[string]any, 32), queued: make(chan map[string]any, 256), data: make(chan []byte, 32), order: make(chan string, 256), done: make(chan struct{})}
	go func() {
		defer close(tb.done)
		for {
			kind, msg, err := conn.ReadMessage()
			if err != nil {
				return
			}
			if kind == websocket.TextMessage {
				var m map[string]any
				_ = json.Unmarshal(msg, &m)
				// A queue report can land between any two frames, so it has its own channel.
				if m["type"] == "queued" {
					select {
					case tb.queued <- m:
					default:
					}
					continue
				}
				tb.order <- fmt.Sprint(m["type"])
				tb.text <- m
			} else {
				tb.order <- "data"
				tb.data <- msg
			}
		}
	}()
	t.Cleanup(func() { conn.Close() })
	if got := tb.next("status"); got["port"] == nil {
		t.Fatalf("status frame has no port: %v", got)
	}
	return tb
}

func (tb *fakeTab) send(m map[string]any) {
	tb.t.Helper()
	if err := tb.conn.WriteJSON(m); err != nil {
		tb.t.Fatal(err)
	}
}

func (tb *fakeTab) sendData(sid uint32, payload []byte) {
	tb.t.Helper()
	frame := make([]byte, 4+len(payload))
	binary.BigEndian.PutUint32(frame, sid)
	copy(frame[4:], payload)
	if err := tb.conn.WriteMessage(websocket.BinaryMessage, frame); err != nil {
		tb.t.Fatal(err)
	}
}

// next returns the next control frame of the given type, failing on any other type first.
func (tb *fakeTab) next(kind string) map[string]any {
	tb.t.Helper()
	select {
	case m := <-tb.text:
		if m["type"] != kind {
			tb.t.Fatalf("wanted a %q frame, got %v", kind, m)
		}
		return m
	case <-time.After(wait):
		tb.t.Fatalf("no %q frame within %s", kind, wait)
	}
	return nil
}

func (tb *fakeTab) nextData() (uint32, string) {
	tb.t.Helper()
	select {
	case f := <-tb.data:
		return binary.BigEndian.Uint32(f), string(f[4:])
	case <-time.After(wait):
		tb.t.Fatalf("no data frame within %s", wait)
	}
	return 0, ""
}

type station struct {
	pc       *webrtc.PeerConnection
	dc       *webrtc.DataChannel
	open     chan struct{}
	closed   chan struct{}
	received chan string
}

func newStation(t *testing.T, networks ...webrtc.NetworkType) *station {
	t.Helper()
	se := webrtc.SettingEngine{}
	se.SetIncludeLoopbackCandidate(true)
	if len(networks) > 0 {
		se.SetNetworkTypes(networks)
	}
	pc, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pc.Close() })
	dc, err := pc.CreateDataChannel("gonogo", nil)
	if err != nil {
		t.Fatal(err)
	}
	s := &station{pc: pc, dc: dc, open: make(chan struct{}), closed: make(chan struct{}), received: make(chan string, 32)}
	dc.OnOpen(func() { close(s.open) })
	dc.OnClose(func() { close(s.closed) })
	dc.OnMessage(func(m webrtc.DataChannelMessage) { s.received <- string(m.Data) })
	return s
}

func (s *station) offer(t *testing.T) string {
	t.Helper()
	offer, err := s.pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	return offer.SDP
}

func (s *station) answer(t *testing.T, sdp string) {
	t.Helper()
	if err := s.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: sdp}); err != nil {
		t.Fatal(err)
	}
}

func waitFor(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(wait):
		t.Fatalf("%s did not happen within %s", what, wait)
	}
}

func (s *station) nextMessage(t *testing.T) string {
	t.Helper()
	select {
	case m := <-s.received:
		return m
	case <-time.After(wait):
		t.Fatalf("station received nothing within %s", wait)
	}
	return ""
}

// join takes a station through offer, answer and the open frame for sid.
func join(t *testing.T, tb *fakeTab, s *station, sid uint32, peerID string) {
	t.Helper()
	tb.send(map[string]any{"type": "offer", "sid": sid, "peerId": peerID, "sdp": s.offer(t)})
	ans := tb.next("answer")
	if uint32(ans["sid"].(float64)) != sid {
		t.Fatalf("answer for sid %v, wanted %d", ans["sid"], sid)
	}
	s.answer(t, ans["sdp"].(string))
	waitFor(t, s.open, "the station's data channel opening")
	got := tb.next("open")
	if uint32(got["sid"].(float64)) != sid {
		t.Fatalf("open for sid %v, wanted %d", got["sid"], sid)
	}
	if got["path"] != "lan" {
		t.Fatalf("a station on loopback joined with path %v, wanted lan", got["path"])
	}
}

func TestTwoStationsAtOnceEachGetTheirOwnMessages(t *testing.T) {
	_, url := startEndpoint(t, Config{})
	tb := dialTab(t, url)
	a, b := newStation(t), newStation(t)
	join(t, tb, a, 1, "station-a")
	join(t, tb, b, 2, "station-b")

	if err := a.dc.SendText("from a"); err != nil {
		t.Fatal(err)
	}
	if sid, msg := tb.nextData(); sid != 1 || msg != "from a" {
		t.Fatalf("tab got sid %d %q, wanted sid 1 \"from a\"", sid, msg)
	}
	if err := b.dc.SendText("from b"); err != nil {
		t.Fatal(err)
	}
	if sid, msg := tb.nextData(); sid != 2 || msg != "from b" {
		t.Fatalf("tab got sid %d %q, wanted sid 2 \"from b\"", sid, msg)
	}

	tb.sendData(2, []byte("to b"))
	tb.sendData(1, []byte("to a"))
	if got := a.nextMessage(t); got != "to a" {
		t.Fatalf("station a got %q", got)
	}
	if got := b.nextMessage(t); got != "to b" {
		t.Fatalf("station b got %q", got)
	}
}

// A browser opens its data channel, and sends on it, without waiting for the endpoint to acknowledge the channel. A detached Pion channel opens the same way.
func TestAStationThatSendsTheMomentItOpensIsAnnouncedBeforeItsMessage(t *testing.T) {
	for sid := uint32(1); sid <= 20; sid++ {
		// An endpoint per join: one still reading the last tab's close answers the next with "busy".
		_, url := startEndpoint(t, Config{})
		tb := dialTab(t, url)
		se := webrtc.SettingEngine{}
		se.SetIncludeLoopbackCandidate(true)
		se.DetachDataChannels()
		pc, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
		if err != nil {
			t.Fatal(err)
		}
		dc, err := pc.CreateDataChannel("gonogo", nil)
		if err != nil {
			t.Fatal(err)
		}
		dc.OnOpen(func() {
			raw, err := dc.Detach()
			if err == nil {
				_, _ = raw.Write([]byte("credential"))
			}
		})
		s := &station{pc: pc}
		tb.send(map[string]any{"type": "offer", "sid": sid, "peerId": "station-a", "sdp": s.offer(t)})
		s.answer(t, tb.next("answer")["sdp"].(string))
		var seen []string
		for len(seen) < 4 {
			select {
			case kind := <-tb.order:
				seen = append(seen, kind)
			case <-time.After(wait):
				t.Fatalf("join %d: the tab saw only %v", sid, seen)
			}
		}
		if strings.Join(seen, " ") != "status answer open data" {
			t.Fatalf("join %d: the tab saw %v, wanted the open frame before the station's message", sid, seen)
		}
		pc.Close()
		tb.conn.Close()
		<-tb.done
	}
}

func TestAStationJoinsOverTCPWhenTheAnswerOffersNoUDP(t *testing.T) {
	_, url := startEndpoint(t, Config{OmitUDP: true})
	tb := dialTab(t, url)
	s := newStation(t, webrtc.NetworkTypeTCP4)
	join(t, tb, s, 7, "station-tcp")
	pair, err := s.pc.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || pair == nil {
		t.Fatalf("no selected pair: %v", err)
	}
	if pair.Remote.Protocol != webrtc.ICEProtocolTCP {
		t.Fatalf("pair is %s, wanted tcp", pair.Remote.Protocol)
	}
	if err := s.dc.SendText("over tcp"); err != nil {
		t.Fatal(err)
	}
	if sid, msg := tb.nextData(); sid != 7 || msg != "over tcp" {
		t.Fatalf("tab got sid %d %q", sid, msg)
	}
}

func TestAnOfferBeyondThePendingCapIsRefusedAsBusy(t *testing.T) {
	_, url := startEndpoint(t, Config{MaxPending: 1})
	tb := dialTab(t, url)
	tb.send(map[string]any{"type": "offer", "sid": 1, "peerId": "a", "sdp": newStation(t).offer(t)})
	tb.next("answer")
	tb.send(map[string]any{"type": "offer", "sid": 2, "peerId": "b", "sdp": newStation(t).offer(t)})
	got := tb.next("close")
	if uint32(got["sid"].(float64)) != 2 || got["reason"] != "busy" {
		t.Fatalf("got %v, wanted close sid 2 busy", got)
	}
}

func TestASessionThatNeverOpensIsDroppedAfterThePendingTimeout(t *testing.T) {
	_, url := startEndpoint(t, Config{PendingTimeout: 200 * time.Millisecond})
	tb := dialTab(t, url)
	tb.send(map[string]any{"type": "offer", "sid": 3, "peerId": "a", "sdp": newStation(t).offer(t)})
	tb.next("answer")
	got := tb.next("close")
	if uint32(got["sid"].(float64)) != 3 || got["reason"] != "timeout" {
		t.Fatalf("got %v, wanted close sid 3 timeout", got)
	}
}

func TestASidAlreadyInUseIsRefused(t *testing.T) {
	_, url := startEndpoint(t, Config{})
	tb := dialTab(t, url)
	tb.send(map[string]any{"type": "offer", "sid": 4, "peerId": "a", "sdp": newStation(t).offer(t)})
	tb.next("answer")
	tb.send(map[string]any{"type": "offer", "sid": 4, "peerId": "b", "sdp": newStation(t).offer(t)})
	got := tb.next("close")
	if got["reason"] != "sid in use" {
		t.Fatalf("got %v", got)
	}
}

func TestTheTabClosingASessionClosesTheStation(t *testing.T) {
	_, url := startEndpoint(t, Config{})
	tb := dialTab(t, url)
	s := newStation(t)
	join(t, tb, s, 5, "station-a")
	tb.send(map[string]any{"type": "close", "sid": 5})
	waitFor(t, s.closed, "the station's data channel closing")
}

func TestASecondTabIsToldBusyAndTheFirstKeepsItsStations(t *testing.T) {
	_, url := startEndpoint(t, Config{})
	first := dialTab(t, url)
	s := newStation(t)
	join(t, first, s, 1, "station-a")

	second, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	_ = second.SetReadDeadline(time.Now().Add(wait))
	_, msg, err := second.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	_ = json.Unmarshal(msg, &got)
	if got["type"] != "busy" {
		t.Fatalf("got %v, wanted a busy frame", got)
	}
	if _, _, err := second.ReadMessage(); err == nil {
		t.Fatal("the refused tab's socket stayed open")
	}
	select {
	case <-first.done:
		t.Fatal("the first tab lost its socket to the second")
	case <-s.closed:
		t.Fatal("the first tab's station was dropped by the second tab")
	case <-time.After(300 * time.Millisecond):
	}
}

func TestATabThatStopsAnsweringPingsIsDroppedAndAnotherTakesOver(t *testing.T) {
	_, url := startEndpoint(t, Config{TabPingInterval: 20 * time.Millisecond, TabTimeout: 150 * time.Millisecond})
	// Never reads, so it never answers a ping.
	dead, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer dead.Close()
	deadline := time.Now().Add(wait)
	for time.Now().Before(deadline) {
		conn, _, err := websocket.DefaultDialer.Dial(url, nil)
		if err != nil {
			t.Fatal(err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(time.Second))
		_, msg, err := conn.ReadMessage()
		conn.Close()
		if err == nil && strings.Contains(string(msg), `"status"`) {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("a tab that stopped answering pings kept the endpoint")
}

// takenOverWithin reports whether a second main screen is accepted (gets a status frame) within d.
func takenOverWithin(t *testing.T, url string, d time.Duration) bool {
	t.Helper()
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		conn, _, err := websocket.DefaultDialer.Dial(url, nil)
		if err != nil {
			t.Fatal(err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(time.Second))
		_, msg, err := conn.ReadMessage()
		conn.Close()
		if err == nil && strings.Contains(string(msg), `"status"`) {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return false
}

func TestATabThatAnswersPingsButSendsNoFrameIsDropped(t *testing.T) {
	_, url := startEndpoint(t, Config{TabPingInterval: 20 * time.Millisecond, TabTimeout: 300 * time.Millisecond})
	// dialTab keeps reading, so the client library answers every ping: the network stack of a page whose scripts are paused.
	dialTab(t, url)
	if !takenOverWithin(t, url, wait) {
		t.Fatal("a tab that only answered pings kept the endpoint")
	}
}

func TestATabThatSendsAliveFramesKeepsTheEndpoint(t *testing.T) {
	_, url := startEndpoint(t, Config{TabPingInterval: 20 * time.Millisecond, TabTimeout: 300 * time.Millisecond})
	tb := dialTab(t, url)
	stop := time.After(1200 * time.Millisecond)
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			if takenOverWithin(t, url, 80*time.Millisecond) {
				t.Fatal("a tab sending alive frames lost the endpoint")
			}
			return
		case <-tick.C:
			tb.send(map[string]any{"type": "alive"})
		}
	}
}

// A connection can report its end after its main screen has gone and the next one has reused its session id.
func TestALateDropOfAGoneTabsSessionLeavesTheNextTabsStationAlone(t *testing.T) {
	e, url := startEndpoint(t, Config{})
	first := dialTab(t, url)
	join(t, first, newStation(t), 1, "station-a")
	e.mu.Lock()
	gone := e.sessions[1]
	e.mu.Unlock()
	first.conn.Close()
	deadline := time.Now().Add(wait)
	for held := true; held; {
		if time.Now().After(deadline) {
			t.Fatal("the endpoint never released the first tab")
		}
		time.Sleep(time.Millisecond)
		e.mu.Lock()
		held = e.tab != nil
		e.mu.Unlock()
	}

	second := dialTab(t, url)
	s := newStation(t)
	join(t, second, s, 1, "station-b")
	e.dropSession(gone, "closed")
	second.sendData(1, []byte("still here"))
	if got := s.nextMessage(t); got != "still here" {
		t.Fatalf("station got %q", got)
	}
	select {
	case m := <-second.text:
		t.Fatalf("the second tab was told of the first tab's session: %v", m)
	default:
	}
}

func TestTheStationClosingTellsTheTab(t *testing.T) {
	_, url := startEndpoint(t, Config{})
	tb := dialTab(t, url)
	s := newStation(t)
	join(t, tb, s, 9, "station-a")
	s.pc.Close()
	got := tb.next("close")
	if uint32(got["sid"].(float64)) != 9 {
		t.Fatalf("got %v", got)
	}
}

func TestTheAnswerNamesThePublicAndLANAddressesOnOnePort(t *testing.T) {
	sdp := "v=0\r\na=ice-ufrag:abcd\r\na=candidate:1 1 udp 2130706431 198.51.100.2 47100 typ host\r\na=candidate:2 1 tcp 1671430143 198.51.100.2 47100 typ host tcptype passive\r\na=end-of-candidates\r\n"
	got := withCandidates(sdp, "203.0.113.7", "198.51.100.20", 47100, false)
	for _, want := range []string{
		"udp 1694498815 203.0.113.7 47100 typ srflx",
		"tcp 1518280447 203.0.113.7 47100 typ srflx raddr 0.0.0.0 rport 47100 tcptype passive",
		"udp 2130706430 198.51.100.20 47100 typ host",
		"tcp 1671430142 198.51.100.20 47100 typ host tcptype passive",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("answer lacks %q:\n%s", want, got)
		}
	}
	if !strings.HasSuffix(got, "a=end-of-candidates\r\n") {
		t.Errorf("the added lines must come before end-of-candidates:\n%s", got)
	}

	tcpOnly := withCandidates(sdp, "203.0.113.7", "198.51.100.20", 47100, true)
	if strings.Contains(tcpOnly, " udp ") {
		t.Errorf("an answer without UDP still names a UDP candidate:\n%s", tcpOnly)
	}
}

// A station that stops reading backs up the endpoint's queue to it, and the tab hears the queue grow and then empty.
func TestTheTabHearsAStationsQueueGrowAndDrain(t *testing.T) {
	_, url := startEndpoint(t, Config{MaxBuffered: 64 << 20})
	tb := dialTab(t, url)
	s := newStation(t)
	join(t, tb, s, 1, "station-a")

	chunk := make([]byte, 32<<10)
	const chunks = 96
	for i := 0; i < chunks; i++ {
		tb.sendData(1, chunk)
	}
	if got := tb.nextQueued(t, func(bytes float64) bool { return bytes > 0 }); got["sid"] != float64(1) {
		t.Fatalf("queue report for sid %v, wanted 1", got["sid"])
	}

	for i := 0; i < chunks; i++ {
		s.nextMessage(t)
	}
	tb.nextQueued(t, func(bytes float64) bool { return bytes == 0 })
}

// A queue report counts every byte of the station's messages the endpoint has taken, so the tab can tell which of what it sent the report has seen.
func TestAQueueReportSaysHowMuchOfTheStationsMessagesTheEndpointHasTaken(t *testing.T) {
	_, url := startEndpoint(t, Config{MaxBuffered: 64 << 20})
	tb := dialTab(t, url)
	s := newStation(t)
	join(t, tb, s, 1, "station-a")

	chunk := make([]byte, 32<<10)
	const chunks = 5
	for i := 0; i < chunks; i++ {
		tb.sendData(1, chunk)
	}
	want := float64(chunks * len(chunk))
	for {
		m := tb.nextQueued(t, func(float64) bool { return true })
		taken, ok := m["taken"].(float64)
		if !ok {
			t.Fatalf("queue report without taken: %v", m)
		}
		if taken > want {
			t.Fatalf("taken %v is more than the %v bytes sent", taken, want)
		}
		if taken == want {
			return
		}
	}
}

// nextQueued returns the next queue report whose bytes satisfy match, skipping any that do not.
func (tb *fakeTab) nextQueued(t *testing.T, match func(float64) bool) map[string]any {
	t.Helper()
	deadline := time.After(wait)
	for {
		select {
		case m := <-tb.queued:
			bytes, _ := m["bytes"].(float64)
			if match(bytes) {
				return m
			}
		case <-deadline:
			t.Fatalf("no matching queue report within %s", wait)
			return nil
		}
	}
}

func TestAFrameMarkedAheadReachesItsStation(t *testing.T) {
	_, url := startEndpoint(t, Config{})
	tb := dialTab(t, url)
	s := newStation(t)
	join(t, tb, s, 3, "station-a")
	tb.sendData(3|aheadBit, []byte("heartbeat"))
	if got := s.nextMessage(t); got != "heartbeat" {
		t.Fatalf("station got %q, wanted the heartbeat sent ahead", got)
	}
}
