// Command colosseum-server is the dumb network router for Colosseum.
//
// It pairs any number of laptop simulation nodes with any number of phone
// controllers in a room, relays WebRTC signaling JSON, relays seat-tagged
// fallback binary input frames from controllers, and fans out opaque binary
// and JSON sync messages between peer laptop nodes.
//
// It never runs physics, parses game state, or holds simulation authority.
package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	roleHost        = "host"
	roleNode        = "node"
	roleController  = "controller"
	maxMessageSize  = 2 * 1024 * 1024 // 2 MiB for full Rapier snapshot sync
	writeTimeout    = 5 * time.Second
	binControllerIn = 0x01
	binPing         = 0x03
)

var roomAlphabet = []byte("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

type outgoing struct {
	messageType int
	data        []byte
}

type peer struct {
	id         string
	seat       int
	role       string
	targetNode string
	conn       *websocket.Conn
	send       chan outgoing
	room       *room
	mu         sync.Mutex
	closed     bool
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

func (p *peer) shutdown() {
	p.mu.Lock()
	if !p.closed {
		p.closed = true
		close(p.send)
	}
	p.mu.Unlock()
}

type seatRecord struct {
	Seat      int    `json:"seat"`
	OwnerNode string `json:"ownerNode"`
	PeerID    string `json:"peerId,omitempty"`
	Kind      string `json:"kind"`
	Label     string `json:"label"`
}

type room struct {
	code        string
	seed        uint32
	nextNodeSeq int
	primaryID   string
	nodes       map[string]*peer
	controllers map[int]*peer
	seats       map[int]*seatRecord
	closeTimer  *time.Timer
}

func newRoom(code string, seed uint32) *room {
	return &room{
		code:        code,
		seed:        seed,
		nodes:       make(map[string]*peer),
		controllers: make(map[int]*peer),
		seats:       make(map[int]*seatRecord),
	}
}

func (r *room) allocateSeatLocked() int {
	for seat := 0; ; seat++ {
		if _, taken := r.seats[seat]; !taken {
			return seat
		}
	}
}

func (r *room) sortedNodeIDsLocked() []string {
	ids := make([]string, 0, len(r.nodes))
	for id := range r.nodes {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func (r *room) sortedSeatsLocked() []seatRecord {
	out := make([]seatRecord, 0, len(r.seats))
	for _, rec := range r.seats {
		out = append(out, *rec)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seat < out[j].Seat })
	return out
}

func (r *room) pickPrimaryLocked() string {
	if _, ok := r.nodes[r.primaryID]; ok {
		return r.primaryID
	}
	ids := r.sortedNodeIDsLocked()
	if len(ids) == 0 {
		r.primaryID = ""
		return ""
	}
	r.primaryID = ids[0]
	return r.primaryID
}

type server struct {
	mu          sync.Mutex
	rooms       map[string]*room
	upgrader    websocket.Upgrader
	gracePeriod time.Duration
	listenAddr  string
	publicURL   string
}

func newServer() *server {
	return &server{
		rooms:       make(map[string]*room),
		gracePeriod: 10 * time.Second,
		listenAddr:  ":8080",
		upgrader: websocket.Upgrader{
			ReadBufferSize:  8192,
			WriteBufferSize: 8192,
			CheckOrigin:     func(*http.Request) bool { return true },
		},
	}
}

func (s *server) routes(dist string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", s.handleWebSocket)
	mux.HandleFunc("/api/info", s.handleInfo)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("ok\n"))
	})
	if dist != "" {
		mux.Handle("/", staticHandler(dist))
	}
	return mux
}

func (s *server) handleInfo(w http.ResponseWriter, _ *http.Request) {
	port := listenPort(s.listenAddr)
	tsIPs, lanIPs := detectAddresses()

	tailscaleURL := strings.TrimRight(s.publicURL, "/")
	urls := make([]string, 0, 1+len(tsIPs)+len(lanIPs))
	if tailscaleURL != "" {
		urls = append(urls, tailscaleURL)
	}
	for _, ip := range tsIPs {
		urls = append(urls, "http://"+ip+":"+port)
	}
	for _, ip := range lanIPs {
		urls = append(urls, "http://"+ip+":"+port)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"port":         port,
		"publicUrl":    tailscaleURL,
		"tailscaleIps": tsIPs,
		"lanIps":       lanIPs,
		"urls":         urls,
	})
}

func listenPort(addr string) string {
	_, port, err := net.SplitHostPort(addr)
	if err != nil || port == "" {
		return "8080"
	}
	return port
}

func isVirtualBridge(name string) bool {
	lower := strings.ToLower(name)
	for _, prefix := range []string{"docker", "br-", "veth", "virbr", "cni", "flannel", "podman"} {
		if strings.HasPrefix(lower, prefix) {
			return true
		}
	}
	return false
}

func detectAddresses() (tailscale []string, lan []string) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil, nil
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, addrErr := iface.Addrs()
		if addrErr != nil {
			continue
		}
		virtual := isVirtualBridge(iface.Name)
		for _, raw := range addrs {
			ipNet, ok := raw.(*net.IPNet)
			if !ok || ipNet.IP == nil || ipNet.IP.IsLoopback() {
				continue
			}
			v4 := ipNet.IP.To4()
			if v4 == nil {
				continue
			}
			// Tailscale CGNAT range: 100.64.0.0/10
			if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
				tailscale = append(tailscale, v4.String())
				continue
			}
			if v4.IsPrivate() && !virtual {
				lan = append(lan, v4.String())
			}
		}
	}
	sort.Strings(tailscale)
	sort.Strings(lan)
	return tailscale, lan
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

func randomSeed() uint32 {
	raw := make([]byte, 4)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	seed := binary.LittleEndian.Uint32(raw)
	if seed == 0 {
		return 1
	}
	return seed
}

func (s *server) createRoomLocked() (*room, bool) {
	for attempt := 0; attempt < 32; attempt++ {
		code := randomCode()
		if _, exists := s.rooms[code]; exists {
			continue
		}
		r := newRoom(code, randomSeed())
		s.rooms[code] = r
		return r, true
	}
	return nil, false
}

func (s *server) attachNode(node *peer, requestedCode string, strictJoin bool) (*room, string) {
	s.mu.Lock()
	defer s.mu.Unlock()

	code := strings.ToUpper(strings.TrimSpace(requestedCode))
	var r *room
	if code != "" {
		if existing, ok := s.rooms[code]; ok {
			r = existing
		} else if strictJoin {
			return nil, "room_not_found"
		}
	}
	if r == nil {
		created, ok := s.createRoomLocked()
		if !ok {
			return nil, "room_allocation_failed"
		}
		r = created
	}

	if r.closeTimer != nil {
		r.closeTimer.Stop()
		r.closeTimer = nil
	}

	r.nextNodeSeq++
	node.id = "n" + strconv.Itoa(r.nextNodeSeq)
	node.room = r
	r.nodes[node.id] = node
	if r.primaryID == "" {
		r.primaryID = node.id
	}
	return r, ""
}

func (s *server) joinController(code string, preferredNode string, ctrl *peer) (*room, int, string) {
	s.mu.Lock()
	defer s.mu.Unlock()

	r, ok := s.rooms[strings.ToUpper(strings.TrimSpace(code))]
	if !ok {
		return nil, -1, "room_not_found"
	}
	target := preferredNode
	if target == "" || r.nodes[target] == nil {
		target = r.pickPrimaryLocked()
	}
	if target == "" {
		return nil, -1, "no_host_online"
	}

	seat := r.allocateSeatLocked()
	ctrl.id = "p" + strconv.Itoa(seat)
	ctrl.seat = seat
	ctrl.targetNode = target
	ctrl.room = r
	r.controllers[seat] = ctrl
	r.seats[seat] = &seatRecord{
		Seat:      seat,
		OwnerNode: target,
		PeerID:    ctrl.id,
		Kind:      "human",
		Label:     "P" + strconv.Itoa(seat+1),
	}
	return r, seat, ""
}

func (s *server) sendJSONLocked(target *peer, payload map[string]any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	target.enqueue(websocket.TextMessage, data)
}

func (s *server) sendError(target *peer, message string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sendJSONLocked(target, map[string]any{"type": "error", "message": message})
}

func (s *server) broadcastNodesLocked(r *room, excludeID string, payload map[string]any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	for id, node := range r.nodes {
		if id == excludeID {
			continue
		}
		node.enqueue(websocket.TextMessage, data)
	}
}

func (s *server) leave(p *peer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := p.room
	if r == nil {
		return
	}
	p.room = nil
	if p.role == roleHost || p.role == roleNode {
		s.leaveNodeLocked(r, p)
		return
	}
	s.leaveControllerLocked(r, p)
}

func (s *server) leaveNodeLocked(r *room, node *peer) {
	if r.nodes[node.id] != node {
		return
	}
	delete(r.nodes, node.id)

	// Release non-controller seats (keyboard/bots) owned by this node.
	for seat, rec := range r.seats {
		if rec.OwnerNode == node.id && rec.PeerID == "" {
			delete(r.seats, seat)
			s.broadcastNodesLocked(r, "", map[string]any{
				"type":      "seat-released",
				"seat":      seat,
				"ownerNode": node.id,
			})
		}
	}

	nextPrimary := r.pickPrimaryLocked()
	if nextPrimary != "" {
		s.reassignControllersLocked(r, node.id, nextPrimary)
		s.broadcastNodesLocked(r, "", map[string]any{
			"type":      "node-left",
			"peer":      node.id,
			"primaryId": nextPrimary,
		})
		return
	}

	// No nodes left: schedule room close after grace period so a quick page
	// reload can reattach without kicking connected phones.
	if s.gracePeriod <= 0 {
		s.closeRoomLocked(r)
		return
	}
	code := r.code
	r.closeTimer = time.AfterFunc(s.gracePeriod, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		current, ok := s.rooms[code]
		if ok && len(current.nodes) == 0 {
			s.closeRoomLocked(current)
		}
	})
}

func (s *server) reassignControllersLocked(r *room, oldNodeID string, newNodeID string) {
	newHost := r.nodes[newNodeID]
	if newHost == nil {
		return
	}
	for seat, ctrl := range r.controllers {
		if ctrl.targetNode != oldNodeID {
			continue
		}
		ctrl.targetNode = newNodeID
		if rec := r.seats[seat]; rec != nil {
			rec.OwnerNode = newNodeID
		}
		s.sendJSONLocked(ctrl, map[string]any{
			"type":     "host-changed",
			"hostNode": newNodeID,
		})
		s.sendJSONLocked(newHost, map[string]any{
			"type":      "peer-joined",
			"peer":      ctrl.id,
			"seat":      seat,
			"ownerNode": newNodeID,
			"kind":      "human",
			"label":     "P" + strconv.Itoa(seat+1),
		})
	}
}

func (s *server) closeRoomLocked(r *room) {
	for seat, ctrl := range r.controllers {
		s.sendJSONLocked(ctrl, map[string]any{"type": "room-closed"})
		ctrl.room = nil
		ctrl.shutdown()
		delete(r.controllers, seat)
	}
	delete(s.rooms, r.code)
}

func (s *server) leaveControllerLocked(r *room, ctrl *peer) {
	if r.controllers[ctrl.seat] == ctrl {
		delete(r.controllers, ctrl.seat)
	}
	delete(r.seats, ctrl.seat)
	s.broadcastNodesLocked(r, "", map[string]any{
		"type":      "peer-left",
		"peer":      ctrl.id,
		"seat":      ctrl.seat,
		"ownerNode": ctrl.targetNode,
	})
	if len(r.nodes) == 0 && len(r.controllers) == 0 {
		if r.closeTimer != nil {
			r.closeTimer.Stop()
		}
		delete(s.rooms, r.code)
	}
}

func (s *server) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	role := r.URL.Query().Get("role")
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(maxMessageSize)

	p := &peer{
		role: role,
		seat: -1,
		conn: conn,
		send: make(chan outgoing, 128),
	}
	go p.writeLoop()

	switch role {
	case roleHost, roleNode:
		strictJoin := r.URL.Query().Get("join") == "1"
		s.runNode(p, r.URL.Query().Get("room"), strictJoin)
	case roleController:
		s.runController(p, r.URL.Query().Get("room"), r.URL.Query().Get("node"))
	default:
		s.sendError(p, "bad_role")
		p.shutdown()
	}
}

func (s *server) runNode(node *peer, requestedCode string, strictJoin bool) {
	r, reason := s.attachNode(node, requestedCode, strictJoin)
	if r == nil {
		s.sendError(node, reason)
		node.shutdown()
		return
	}

	s.mu.Lock()
	s.sendJSONLocked(node, map[string]any{
		"type":      "room",
		"code":      r.code,
		"peerId":    node.id,
		"seed":      r.seed,
		"primaryId": r.primaryID,
		"isPrimary": r.primaryID == node.id,
		"nodes":     r.sortedNodeIDsLocked(),
		"seats":     r.sortedSeatsLocked(),
	})
	s.broadcastNodesLocked(r, node.id, map[string]any{
		"type":      "node-joined",
		"peer":      node.id,
		"primaryId": r.primaryID,
	})
	// Re-announce any orphaned controllers if this node reattached into a grace room.
	for seat, ctrl := range r.controllers {
		if r.nodes[ctrl.targetNode] == nil {
			ctrl.targetNode = node.id
			if rec := r.seats[seat]; rec != nil {
				rec.OwnerNode = node.id
			}
			s.sendJSONLocked(ctrl, map[string]any{
				"type":     "host-changed",
				"hostNode": node.id,
			})
			s.sendJSONLocked(node, map[string]any{
				"type":      "peer-joined",
				"peer":      ctrl.id,
				"seat":      seat,
				"ownerNode": node.id,
				"kind":      "human",
				"label":     "P" + strconv.Itoa(seat+1),
			})
		}
	}
	s.mu.Unlock()

	defer func() {
		s.leave(node)
		node.shutdown()
	}()

	for {
		messageType, data, err := node.conn.ReadMessage()
		if err != nil {
			return
		}
		if messageType == websocket.BinaryMessage {
			s.fanOutNodeBinary(node, data)
			continue
		}
		s.handleNodeJSON(node, data)
	}
}

func (s *server) fanOutNodeBinary(from *peer, data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := from.room
	if r == nil {
		return
	}
	for id, other := range r.nodes {
		if id == from.id {
			continue
		}
		other.enqueue(websocket.BinaryMessage, data)
	}
}

func (s *server) handleNodeJSON(from *peer, data []byte) {
	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err != nil {
		s.sendError(from, "invalid_json")
		return
	}
	msgType, _ := payload["type"].(string)
	switch msgType {
	case "claim-seat":
		s.handleClaimSeat(from, payload)
		return
	case "release-seat":
		s.handleReleaseSeat(from, payload)
		return
	}

	to, _ := payload["to"].(string)
	payload["from"] = from.id

	s.mu.Lock()
	defer s.mu.Unlock()
	r := from.room
	if r == nil {
		return
	}
	if to == "" || to == "*" {
		s.broadcastNodesLocked(r, from.id, payload)
		return
	}
	if targetNode := r.nodes[to]; targetNode != nil {
		s.sendJSONLocked(targetNode, payload)
		return
	}
	for _, ctrl := range r.controllers {
		if ctrl.id == to {
			s.sendJSONLocked(ctrl, payload)
			return
		}
	}
	s.sendJSONLocked(from, map[string]any{"type": "error", "message": "unknown_peer"})
}

func (s *server) handleClaimSeat(from *peer, payload map[string]any) {
	kind, _ := payload["kind"].(string)
	if kind != "bot" {
		kind = "human"
	}
	label, _ := payload["label"].(string)
	requestID, _ := payload["requestId"].(string)

	s.mu.Lock()
	defer s.mu.Unlock()
	r := from.room
	if r == nil {
		return
	}
	seat := r.allocateSeatLocked()
	if label == "" {
		if kind == "bot" {
			label = "BOT " + strconv.Itoa(seat+1)
		} else {
			label = "P" + strconv.Itoa(seat+1)
		}
	}
	r.seats[seat] = &seatRecord{
		Seat:      seat,
		OwnerNode: from.id,
		Kind:      kind,
		Label:     label,
	}
	s.broadcastNodesLocked(r, "", map[string]any{
		"type":      "seat-claimed",
		"seat":      seat,
		"ownerNode": from.id,
		"kind":      kind,
		"label":     label,
		"requestId": requestID,
	})
}

func (s *server) handleReleaseSeat(from *peer, payload map[string]any) {
	seatVal, ok := payload["seat"].(float64)
	if !ok {
		return
	}
	seat := int(seatVal)

	s.mu.Lock()
	defer s.mu.Unlock()
	r := from.room
	if r == nil {
		return
	}
	rec, exists := r.seats[seat]
	if !exists || rec.PeerID != "" || rec.OwnerNode != from.id {
		return
	}
	delete(r.seats, seat)
	s.broadcastNodesLocked(r, "", map[string]any{
		"type":      "seat-released",
		"seat":      seat,
		"ownerNode": from.id,
	})
}

func (s *server) runController(ctrl *peer, code string, preferredNode string) {
	r, seat, reason := s.joinController(code, preferredNode, ctrl)
	if r == nil {
		s.sendError(ctrl, reason)
		ctrl.shutdown()
		return
	}

	label := "P" + strconv.Itoa(seat+1)
	s.mu.Lock()
	s.sendJSONLocked(ctrl, map[string]any{
		"type":     "joined",
		"peerId":   ctrl.id,
		"seat":     seat,
		"room":     r.code,
		"hostNode": ctrl.targetNode,
		"label":    label,
	})
	s.broadcastNodesLocked(r, "", map[string]any{
		"type":      "peer-joined",
		"peer":      ctrl.id,
		"seat":      seat,
		"ownerNode": ctrl.targetNode,
		"kind":      "human",
		"label":     label,
	})
	s.mu.Unlock()

	defer func() {
		s.leave(ctrl)
		ctrl.shutdown()
	}()

	for {
		messageType, data, err := ctrl.conn.ReadMessage()
		if err != nil {
			return
		}
		s.relayFromController(ctrl, data, messageType)
	}
}

func (s *server) relayFromController(from *peer, data []byte, messageType int) {
	s.mu.Lock()
	r := from.room
	var target *peer
	if r != nil {
		target = r.nodes[from.targetNode]
		if target == nil && r.primaryID != "" {
			target = r.nodes[r.primaryID]
		}
	}
	seat := from.seat
	s.mu.Unlock()

	if target == nil {
		return
	}
	if messageType == websocket.BinaryMessage {
		// Echo tiny ping frames directly so controllers can measure WS RTT.
		if len(data) == 5 && data[0] == binPing {
			from.enqueue(websocket.BinaryMessage, data)
			return
		}
		wrapped := make([]byte, 3+len(data))
		wrapped[0] = binControllerIn
		binary.LittleEndian.PutUint16(wrapped[1:3], uint16(seat))
		copy(wrapped[3:], data)
		target.enqueue(websocket.BinaryMessage, wrapped)
		return
	}

	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err != nil {
		s.sendError(from, "invalid_json")
		return
	}
	payload["from"] = from.id
	payload["seat"] = seat

	s.mu.Lock()
	s.sendJSONLocked(target, payload)
	s.mu.Unlock()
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
	publicURL := flag.String("public-url", os.Getenv("COLOSSEUM_PUBLIC_URL"), "public URL for QR codes (optional)")
	flag.Parse()

	if dist != nil && *dist != "" {
		if _, err := os.Stat(filepath.Join(*dist, "index.html")); err != nil {
			log.Printf("warning: %s has no index.html; serving signalling only", *dist)
			*dist = ""
		}
	}

	s := newServer()
	s.listenAddr = *addr
	s.publicURL = *publicURL
	handler := s.routes(*dist)
	log.Printf("colosseum router listening on %s (static: %q, public: %q)", *addr, *dist, *publicURL)
	if err := http.ListenAndServe(*addr, handler); err != nil {
		log.Fatal(err)
	}
}
