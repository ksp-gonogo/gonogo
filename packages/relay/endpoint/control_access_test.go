package main

import (
	"net/http"
	"testing"

	"github.com/gorilla/websocket"
)

func TestControlSocketAnswersOnlyThisComputer(t *testing.T) {
	cases := []struct {
		name   string
		origin string
		host   string
		opens  bool
	}{
		{"the relay's proxy, which sends no origin", "", "", true},
		{"a page on localhost", "http://localhost:8080", "", true},
		{"a page on 127.0.0.1", "http://127.0.0.1:8080", "", true},
		{"a page on ::1", "http://[::1]:8080", "", true},
		{"addressed to localhost", "", "localhost:3003", true},
		{"addressed to localhost in capitals", "", "LOCALHOST:3003", true},
		{"addressed to ::1", "", "[::1]:3003", true},
		{"addressed to localhost with no port", "", "localhost", true},
		{"another website", "https://evil.example", "", false},
		{"the public app, which goes through the relay", "https://ksp-gonogo.github.io", "", false},
		{"a page with no address", "null", "", false},
		{"a file", "file://", "", false},
		{"a name that starts like localhost", "http://localhost.evil.example", "", false},
		{"a user name that looks like localhost", "http://localhost@evil.example", "", false},
		{"another computer's page", "http://198.51.100.20:8080", "", false},
		{"another computer's address", "", "198.51.100.20:3003", false},
		{"a website's name pointed here", "", "rebound.evil.example:3003", false},
		{"a website's name pointed here, from a local page", "http://localhost:8080", "rebound.evil.example:3003", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, url := startEndpoint(t, Config{})
			h := http.Header{}
			if c.origin != "" {
				h.Set("Origin", c.origin)
			}
			if c.host != "" {
				h.Set("Host", c.host)
			}
			conn, res, err := websocket.DefaultDialer.Dial(url, h)
			if conn != nil {
				conn.Close()
			}
			if c.opens {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				return
			}
			if err == nil {
				t.Fatal("opened")
			}
			if res == nil || res.StatusCode != http.StatusForbidden {
				t.Fatalf("want a 403, got %v (%v)", res, err)
			}
		})
	}
}

func TestControlSocketRefusesABlankOrigin(t *testing.T) {
	_, url := startEndpoint(t, Config{})
	conn, res, err := websocket.DefaultDialer.Dial(url, http.Header{"Origin": {""}})
	if err == nil {
		conn.Close()
		t.Fatal("opened")
	}
	if res == nil || res.StatusCode != http.StatusForbidden {
		t.Fatalf("want a 403, got %v (%v)", res, err)
	}
}
