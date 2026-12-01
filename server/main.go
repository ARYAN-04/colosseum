// Command colosseum-server is the dumb network router for Colosseum.
//
// It does three things and nothing else:
//   - pairs a host laptop with up to two phone controllers in a room,
//   - relays WebRTC signaling JSON between them,
//   - relays opaque binary frames to the host for future laptop-to-laptop sync.
//
// It never parses physics, inputs, or game state. All simulation happens in
// the deterministic sandbox on the clients.
package main

import (
	"crypto/rand"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	roleHost       = "host"
	roleController = "controller"
	maxControllers = 2
	maxMessageSize = 64 * 1024
	writeTimeout   = 5 * time.Second
)

var roomAlphabet = []byte("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

type outgoing struct {
	messageType int
	data        []byte
}

type peer struct {
	id     string
	seat   int
	role   string
	conn   *websocket.Conn
	send   chan outgoing
	room   *room
	mu     sync.Mutex
	closed bool
}

func (p *peer) enqueue(messageType int, data []byte) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return false
	}
	select {
	case p.send <- outgoing{messageType: messageType, data: data}:
		return true
	default:
		return false
	}
}

func (p *peer) writeLoop() {
	defer func() { _ = p.conn.Close() }()
	for msg := range p.send {
		_ = p.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
		if err := p.conn.WriteMessage(msg.messageType, msg.data); err != nil {
			return
		}
	}
}

// shutdown flushes queued messages, then closes the socket from writeLoop.
func (p *peer) shutdown() {
	p.mu.Lock()
	if !p.closed {
		p.closed = true
		close(p.send)
	}
	p.mu.Unlock()
}

type room struct {
	code        string
	host        *peer
	controllers [maxControllers]*peer
}

func (r *room) controllerCount() int {
	count := 0
	for _, controller := range r.controllers {
		if controller != nil {
			count++
		}
	}
	return count
}

type server struct {
	mu       sync.Mutex
	rooms    map[string]*room
	upgrader websocket.Upgrader
}

func newServer() *server {
	return &server{
		rooms: make(map[string]*room),
		upgrader: websocket.Upgrader{
			ReadBufferSize:  4096,
			WriteBufferSize: 4096,
			// LAN-only deployment; the host and phones are separate origins
			// during development (Vite on another port).
			CheckOrigin: func(*http.Request) bool { return true },
		},
	}
}

func (s *server) routes(dist string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", s.handleWebSocket)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("ok\n"))
	})
	if dist != "" {
		mux.Handle("/", staticHandler(dist))
	}
	return mux
}

func randomCode() string {
	raw := make([]byte, 4)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	code := make([]byte, 4)
	for i, b := range raw {
		code[i] = roomAlphabet[int(b)%len(roomAlphabet)]
	}
	return string(code)
}

func (s *server) createRoom(host *peer) (*room, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for attempt := 0; attempt < 32; attempt++ {
		code := randomCode()
		if _, exists := s.rooms[code]; exists {
			continue
		}
		r := &room{code: code, host: host}
		s.rooms[code] = r
		return r, true
	}
	return nil, false
}

func (s *server) joinRoom(code string, controller *peer) (*room, int, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.rooms[strings.ToUpper(strings.TrimSpace(code))]
	if !ok {
		return nil, -1, "room_not_found"
	}
	for seat, existing := range r.controllers {
		if existing == nil {
			r.controllers[seat] = controller
			return r, seat, ""
		}
	}
	return nil, -1, "room_full"
}

func (s *server) leave(peer *peer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := peer.room
	if r == nil {
		return
	}
	if peer.role == roleHost {
		if r.host == peer {
			r.host = nil
		}
		for seat, controller := range r.controllers {
			if controller != nil {
				s.sendJSONLocked(controller, map[string]any{
					"type": "room-closed",
				})
				controller.room = nil
				controller.shutdown()
				r.controllers[seat] = nil
			}
		}
		delete(s.rooms, r.code)
		return
	}
	if r.controllers[peer.seat] == peer {
		r.controllers[peer.seat] = nil
	}
	if r.host != nil {
		s.sendJSONLocked(r.host, map[string]any{
			"type": "peer-left",
			"peer": peer.id,
			"seat": peer.seat,
		})
	}
	if r.host == nil && r.controllerCount() == 0 {
		delete(s.rooms, r.code)
	}
}

func (s *server) sendJSONLocked(target *peer, payload map[string]any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	target.enqueue(websocket.TextMessage, data)
}

func (s *server) findController(r *room, id string) *peer {
	for _, controller := range r.controllers {
		if controller != nil && controller.id == id {
			return controller
		}
	}
	return nil
}

func (s *server) relayToHost(from *peer, data []byte, messageType int) {
	s.mu.Lock()
	r := from.room
	var host *peer
	if r != nil {
		host = r.host
	}
	s.mu.Unlock()
	if host == nil {
		return
	}
	if messageType == websocket.BinaryMessage {
		host.enqueue(websocket.BinaryMessage, data)
		return
	}
	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err != nil {
		s.sendError(from, "invalid_json")
		return
	}
	payload["from"] = from.id
	payload["seat"] = from.seat
	s.mu.Lock()
	s.sendJSONLocked(host, payload)
	s.mu.Unlock()
}

func (s *server) relayToController(from *peer, data []byte) {
	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err != nil {
		s.sendError(from, "invalid_json")
		return
	}
	to, _ := payload["to"].(string)
	if to == "" {
		s.sendError(from, "missing_to")
		return
	}
	s.mu.Lock()
	r := from.room
	var target *peer
	if r != nil {
		target = s.findController(r, to)
	}
	if target == nil {
		s.mu.Unlock()
		s.sendError(from, "unknown_peer")
		return
	}
	payload["from"] = from.id
	data, err := json.Marshal(payload)
	if err == nil {
		target.enqueue(websocket.TextMessage, data)
	}
	s.mu.Unlock()
}

func (s *server) sendError(target *peer, message string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sendJSONLocked(target, map[string]any{"type": "error", "message": message})
}

func (s *server) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	role := r.URL.Query().Get("role")
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(maxMessageSize)

	peer := &peer{
		role: role,
		seat: -1,
		conn: conn,
		send: make(chan outgoing, 64),
	}
	go peer.writeLoop()

	switch role {
	case roleHost:
		s.runHost(peer, r.URL.Query().Get("room"))
	case roleController:
		s.runController(peer, r.URL.Query().Get("room"))
	default:
		s.sendError(peer, "bad_role")
		peer.shutdown()
	}
}

func (s *server) runHost(peer *peer, requestedCode string) {
	var r *room
	if requestedCode == "" {
		created, ok := s.createRoom(peer)
		if !ok {
			s.sendError(peer, "room_allocation_failed")
			peer.shutdown()
			return
		}
		r = created
	} else {
		// A host may reopen its own room after a page reload.
		s.mu.Lock()
		existing, ok := s.rooms[strings.ToUpper(requestedCode)]
		if ok && existing.host == nil {
			existing.host = peer
			r = existing
		}
		s.mu.Unlock()
		if r == nil {
			created, ok := s.createRoom(peer)
			if !ok {
				s.sendError(peer, "room_allocation_failed")
				peer.shutdown()
				return
			}
			r = created
		}
	}
	peer.id = "host"
	peer.room = r

	s.mu.Lock()
	s.sendJSONLocked(peer, map[string]any{
		"type":   "room",
		"code":   r.code,
		"peerId": peer.id,
		"seats":  maxControllers,
	})
	for seat, controller := range r.controllers {
		if controller != nil {
			s.sendJSONLocked(peer, map[string]any{
				"type": "peer-joined",
				"peer": controller.id,
				"seat": seat,
			})
		}
	}
	s.mu.Unlock()

	defer func() {
		s.leave(peer)
		peer.shutdown()
	}()

	for {
		messageType, data, err := peer.conn.ReadMessage()
		if err != nil {
			return
		}
		if messageType == websocket.BinaryMessage {
			// Future laptop-to-laptop relay: fan out binary frames to controllers.
			s.mu.Lock()
			for _, controller := range r.controllers {
				if controller != nil {
					controller.enqueue(websocket.BinaryMessage, data)
				}
			}
			s.mu.Unlock()
			continue
		}
		s.relayToController(peer, data)
	}
}

func (s *server) runController(peer *peer, code string) {
	r, seat, reason := s.joinRoom(code, peer)
	if r == nil {
		s.sendError(peer, reason)
		peer.shutdown()
		return
	}
	peer.id = "p" + string(rune('0'+seat))
	peer.seat = seat
	peer.room = r

	s.mu.Lock()
	s.sendJSONLocked(peer, map[string]any{
		"type":   "joined",
		"peerId": peer.id,
		"seat":   seat,
		"room":   r.code,
	})
	if r.host != nil {
		s.sendJSONLocked(r.host, map[string]any{
			"type": "peer-joined",
			"peer": peer.id,
			"seat": seat,
		})
	}
	s.mu.Unlock()

	defer func() {
		s.leave(peer)
		peer.shutdown()
	}()

	for {
		messageType, data, err := peer.conn.ReadMessage()
		if err != nil {
			return
		}
		s.relayToHost(peer, data, messageType)
	}
}

func staticHandler(dist string) http.HandlerFunc {
	root, err := filepath.Abs(dist)
	if err != nil {
		panic(err)
	}
	return func(w http.ResponseWriter, r *http.Request) {
		requested := filepath.Clean("/" + r.URL.Path)
		candidate := filepath.Join(root, requested)
		rel, relErr := filepath.Rel(root, candidate)
		if relErr == nil && !strings.HasPrefix(rel, "..") && fileExists(candidate) {
			http.ServeFile(w, r, candidate)
			return
		}
		// Only page navigations fall back to HTML; a missing hashed asset is a
		// real 404 so browsers do not cache an HTML body as JavaScript.
		if filepath.Ext(requested) != "" {
			http.NotFound(w, r)
			return
		}
		fallback := filepath.Join(root, "index.html")
		if strings.HasPrefix(requested, "/controller") {
			fallback = filepath.Join(root, "controller", "index.html")
		}
		http.ServeFile(w, r, fallback)
	}
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	dist := flag.String("dist", "", "built web app directory (optional)")
	flag.Parse()

	if dist != nil && *dist != "" {
		if _, err := os.Stat(filepath.Join(*dist, "index.html")); err != nil {
			log.Printf("warning: %s has no index.html; serving signalling only", *dist)
			*dist = ""
		}
	}

	s := newServer()
	handler := s.routes(*dist)
	log.Printf("colosseum router listening on %s (static: %q)", *addr, *dist)
	if err := http.ListenAndServe(*addr, handler); err != nil {
		log.Fatal(err)
	}
}
