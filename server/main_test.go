package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type client struct {
	t    *testing.T
	conn *websocket.Conn
}

func (c *client) read() map[string]any {
	c.t.Helper()
	_ = c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, data, err := c.conn.ReadMessage()
	if err != nil {
		c.t.Fatalf("read: %v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err != nil {
		c.t.Fatalf("unmarshal %q: %v", data, err)
	}
	return payload
}

func (c *client) writeJSON(payload map[string]any) {
	c.t.Helper()
	if err := c.conn.WriteJSON(payload); err != nil {
		c.t.Fatalf("write: %v", err)
	}
}

func (c *client) close() {
	_ = c.conn.Close()
}

func startServer(t *testing.T) *httptest.Server {
	t.Helper()
	s := newServer()
	ts := httptest.NewServer(s.routes(""))
	t.Cleanup(ts.Close)
	return ts
}

func dial(t *testing.T, ts *httptest.Server, query string) *client {
	t.Helper()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws?" + query
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial %s: %v", url, err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return &client{t: t, conn: conn}
}

func joinRoom(t *testing.T, ts *httptest.Server, code string) *client {
	t.Helper()
	c := dial(t, ts, "role=controller&room="+code)
	joined := c.read()
	if joined["type"] != "joined" {
		t.Fatalf("expected joined, got %v", joined)
	}
	return c
}

func TestSignalingRelay(t *testing.T) {
	ts := startServer(t)
	host := dial(t, ts, "role=host")
	room := host.read()
	if room["type"] != "room" {
		t.Fatalf("expected room, got %v", room)
	}
	code, _ := room["code"].(string)
	if len(code) != 4 {
		t.Fatalf("bad room code %q", code)
	}

	phone := joinRoom(t, ts, code)
	peerJoined := host.read()
	if peerJoined["type"] != "peer-joined" || peerJoined["peer"] != "p0" {
		t.Fatalf("expected p0 peer-joined, got %v", peerJoined)
	}

	host.writeJSON(map[string]any{
		"type": "offer",
		"to":   "p0",
		"sdp":  "offer-sdp",
	})
	offer := phone.read()
	if offer["type"] != "offer" || offer["sdp"] != "offer-sdp" || offer["from"] != "host" {
		t.Fatalf("bad offer relay: %v", offer)
	}

	phone.writeJSON(map[string]any{
		"type": "answer",
		"sdp":  "answer-sdp",
	})
	answer := host.read()
	if answer["type"] != "answer" || answer["from"] != "p0" || answer["seat"].(float64) != 0 {
		t.Fatalf("bad answer relay: %v", answer)
	}

	// Binary frames are opaque and go straight to the host.
	binary := []byte{1, 2, 3, 4, 5, 6, 7, 8}
	_ = phone.conn.SetWriteDeadline(time.Now().Add(time.Second))
	if err := phone.conn.WriteMessage(websocket.BinaryMessage, binary); err != nil {
		t.Fatalf("write binary: %v", err)
	}
	_ = host.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	messageType, data, err := host.conn.ReadMessage()
	if err != nil {
		t.Fatalf("read binary: %v", err)
	}
	if messageType != websocket.BinaryMessage {
		t.Fatalf("expected binary, got message type %d", messageType)
	}
	for i := range binary {
		if data[i] != binary[i] {
			t.Fatalf("binary payload changed: %v", data)
		}
	}
}

func TestRoomFull(t *testing.T) {
	ts := startServer(t)
	host := dial(t, ts, "role=host")
	code := host.read()["code"].(string)
	joinRoom(t, ts, code)
	joinRoom(t, ts, code)
	_ = host.read()
	_ = host.read()

	third := dial(t, ts, "role=controller&room="+code)
	reply := third.read()
	if reply["type"] != "error" || reply["message"] != "room_full" {
		t.Fatalf("expected room_full, got %v", reply)
	}
}

func TestUnknownRoom(t *testing.T) {
	ts := startServer(t)
	phone := dial(t, ts, "role=controller&room=ZZZZ")
	reply := phone.read()
	if reply["type"] != "error" || reply["message"] != "room_not_found" {
		t.Fatalf("expected room_not_found, got %v", reply)
	}
}

func TestDisconnectNotifiesHost(t *testing.T) {
	ts := startServer(t)
	host := dial(t, ts, "role=host")
	code := host.read()["code"].(string)
	phone := joinRoom(t, ts, code)
	_ = host.read()

	phone.close()
	_ = host.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		_, data, err := host.conn.ReadMessage()
		if err != nil {
			t.Fatalf("host read: %v", err)
		}
		var payload map[string]any
		if err := json.Unmarshal(data, &payload); err != nil {
			continue
		}
		if payload["type"] == "peer-left" && payload["peer"] == "p0" {
			return
		}
	}
}

func TestHostLeaveClosesController(t *testing.T) {
	ts := startServer(t)
	host := dial(t, ts, "role=host")
	code := host.read()["code"].(string)
	phone := joinRoom(t, ts, code)
	_ = host.read()

	host.close()
	_ = phone.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, data, err := phone.conn.ReadMessage()
	if err != nil {
		// A closed connection is also acceptable.
		return
	}
	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if payload["type"] != "room-closed" {
		t.Fatalf("expected room-closed, got %v", payload)
	}
}
