package main

import (
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
)

/*
fromThisComputer reports whether a request to the control socket was addressed to this computer
and, if a web page sent it, whether the page came from this computer too. A browser lets any
page it has open connect here, saying only where the page came from in Origin, and a website can
point its own name at this computer, which only Host shows. The relay's proxy checks the main
screen's page itself, then connects with neither.
*/
func fromThisComputer(r *http.Request) bool {
	if !isLoopbackHost(hostOf(r.Host)) {
		return false
	}
	origins, sent := r.Header["Origin"]
	if !sent {
		return true
	}
	if len(origins) != 1 {
		return false
	}
	u, err := url.Parse(origins[0])
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && isLoopbackHost(u.Hostname())
}

func hostOf(hostport string) string {
	if host, _, err := net.SplitHostPort(hostport); err == nil {
		return host
	}
	return strings.TrimSuffix(strings.TrimPrefix(hostport, "["), "]")
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// refuseControl names neither address in its log line, because the relay may ship the line off this computer.
func refuseControl(w http.ResponseWriter) {
	log.Print("refused a control connection that did not come from this computer")
	http.Error(w, http.StatusText(http.StatusForbidden), http.StatusForbidden)
}
