package main

import (
	"encoding/binary"
	"encoding/json"
	"net/http"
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

func (c *client) readUntil(msgType string) map[string]any {
	c.t.Helper()
	for i := 0; i < 16; i++ {
		msg := c.read()
		if msg["type"] == msgType {
			return msg
		}
	}
	c.t.Fatalf("never received message type %q", msgType)
	return nil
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

func startServer(t *testing.T, grace time.Duration) *httptest.Server {
	t.Helper()
	s := newServer()
	s.gracePeriod = grace
	s.publicURL = "https://colosseum.tailnet.ts.net"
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

func joinRoom(t *testing.T, ts *httptest.Server, code string) (*client, int) {
	t.Helper()
	c := dial(t, ts, "role=controller&room="+code)
	joined := c.read()
	if joined["type"] != "joined" {
		t.Fatalf("expected joined, got %v", joined)
	}
	return c, int(joined["seat"].(float64))
}

func TestSignalingAndTaggedBinaryFallback(t *testing.T) {
	ts := startServer(t, 0)
	host := dial(t, ts, "role=host")
	room := host.read()
	if room["type"] != "room" {
		t.Fatalf("expected room, got %v", room)
	}
	code := room["code"].(string)
	if len(code) != 4 {
		t.Fatalf("bad room code %q", code)
	}

	phone, seat := joinRoom(t, ts, code)
	if seat != 0 {
		t.Fatalf("expected seat 0, got %d", seat)
	}
	peerJoined := host.readUntil("peer-joined")
	if peerJoined["peer"] != "p0" {
		t.Fatalf("expected p0 peer-joined, got %v", peerJoined)
	}

	host.writeJSON(map[string]any{
		"type": "offer",
		"to":   "p0",
		"sdp":  "offer-sdp",
	})
	offer := phone.read()
	if offer["type"] != "offer" || offer["sdp"] != "offer-sdp" || offer["from"] != "n1" {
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

	// Controller binary fallback frames are wrapped with [0x01, seat(u16 LE), payload...].
	binaryPayload := []byte{1, 2, 3, 4, 5, 6, 7, 8}
	_ = phone.conn.SetWriteDeadline(time.Now().Add(time.Second))
	if err := phone.conn.WriteMessage(websocket.BinaryMessage, binaryPayload); err != nil {
		t.Fatalf("write binary: %v", err)
	}
	_ = host.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	messageType, data, err := host.conn.ReadMessage()
	if err != nil {
		t.Fatalf("read binary: %v", err)
	}
	if messageType != websocket.BinaryMessage {
		t.Fatalf("expected binary, got %d", messageType)
	}
	if len(data) != 11 || data[0] != binControllerIn {
		t.Fatalf("bad binary envelope: %v", data)
	}
	if gotSeat := binary.LittleEndian.Uint16(data[1:3]); gotSeat != 0 {
		t.Fatalf("expected seat 0, got %d", gotSeat)
	}
	for i := range binaryPayload {
		if data[3+i] != binaryPayload[i] {
			t.Fatalf("binary payload changed: %v", data)
		}
	}
}

func TestUnboundedControllersAndSeatReuse(t *testing.T) {
	ts := startServer(t, 0)
	host := dial(t, ts, "role=host")
	code := host.read()["code"].(string)

	controllers := make([]*client, 6)
	for i := 0; i < 6; i++ {
		c, seat := joinRoom(t, ts, code)
		if seat != i {
			t.Fatalf("expected seat %d, got %d", i, seat)
		}
		controllers[i] = c
		host.readUntil("peer-joined")
	}

	// Drop seat 2 and verify next joiner gets seat 2.
	controllers[2].close()
	left := host.readUntil("peer-left")
	if int(left["seat"].(float64)) != 2 {
		t.Fatalf("expected seat 2 leave, got %v", left)
	}
	_, reused := joinRoom(t, ts, code)
	if reused != 2 {
		t.Fatalf("expected reused seat 2, got %d", reused)
	}
}

func TestMultiLaptopNodesRelayAndFailover(t *testing.T) {
	ts := startServer(t, 0)
	node1 := dial(t, ts, "role=host")
	room1 := node1.read()
	code := room1["code"].(string)
	seed1 := room1["seed"].(float64)

	node2 := dial(t, ts, "role=node&join=1&room="+code)
	room2 := node2.read()
	if room2["code"] != code || room2["seed"].(float64) != seed1 || room2["isPrimary"] != false {
		t.Fatalf("unexpected second node room info: %v", room2)
	}
	joinedNotice := node1.readUntil("node-joined")
	if joinedNotice["peer"] != "n2" {
		t.Fatalf("expected n2 joined, got %v", joinedNotice)
	}

	// Node-to-node binary broadcast reaches peer laptop unmodified.
	batch := []byte{0x02, 10, 0, 0, 0, 1, 0, 0}
	_ = node1.conn.WriteMessage(websocket.BinaryMessage, batch)
	_ = node2.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	mt, got, err := node2.conn.ReadMessage()
	if err != nil || mt != websocket.BinaryMessage || len(got) != len(batch) {
		t.Fatalf("node binary fanout failed: mt=%d got=%v err=%v", mt, got, err)
	}

	// Claim local bot seat on node1; both nodes receive seat-claimed.
	node1.writeJSON(map[string]any{"type": "claim-seat", "kind": "bot", "label": "BOT 1"})
	c1 := node1.readUntil("seat-claimed")
	c2 := node2.readUntil("seat-claimed")
	if c1["seat"] != c2["seat"] || c2["kind"] != "bot" {
		t.Fatalf("seat-claimed mismatch: %v vs %v", c1, c2)
	}

	// Connect controller to node1, then close node1: controller should fail over to node2.
	phone, _ := joinRoom(t, ts, code)
	node1.readUntil("peer-joined")
	node2.readUntil("peer-joined")

	node1.close()
	hostChanged := phone.readUntil("host-changed")
	if hostChanged["hostNode"] != "n2" {
		t.Fatalf("expected failover to n2, got %v", hostChanged)
	}
	nodeLeft := node2.readUntil("node-left")
	if nodeLeft["primaryId"] != "n2" {
		t.Fatalf("expected n2 promoted to primary, got %v", nodeLeft)
	}
}

func TestStrictJoinUnknownRoomAndInfo(t *testing.T) {
	ts := startServer(t, 0)
	node := dial(t, ts, "role=node&join=1&room=ZZZZ")
	reply := node.read()
	if reply["type"] != "error" || reply["message"] != "room_not_found" {
		t.Fatalf("expected room_not_found, got %v", reply)
	}

	resp, err := http.Get(ts.URL + "/api/info")
	if err != nil {
		t.Fatalf("GET /api/info: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	var info map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		t.Fatalf("decode info: %v", err)
	}
	if info["publicUrl"] != "https://colosseum.tailnet.ts.net" {
		t.Fatalf("unexpected info: %v", info)
	}
}

func TestGracePeriodAllowsHostReattach(t *testing.T) {
	ts := startServer(t, 500*time.Millisecond)
	host := dial(t, ts, "role=host")
	code := host.read()["code"].(string)
	phone, _ := joinRoom(t, ts, code)
	host.readUntil("peer-joined")

	host.close()
	// Reattach before grace expires.
	reattached := dial(t, ts, "role=host&room="+code)
	room := reattached.read()
	if room["code"] != code {
		t.Fatalf("expected same room %s, got %v", code, room)
	}
	changed := phone.readUntil("host-changed")
	if changed["hostNode"] != room["peerId"] {
		t.Fatalf("expected phone reattached to %v, got %v", room["peerId"], changed)
	}
}

func TestHostLeaveClosesControllerWhenNoGrace(t *testing.T) {
	ts := startServer(t, 0)
	host := dial(t, ts, "role=host")
	code := host.read()["code"].(string)
	phone, _ := joinRoom(t, ts, code)
	host.readUntil("peer-joined")

	host.close()
	_ = phone.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, data, err := phone.conn.ReadMessage()
	if err != nil {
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
