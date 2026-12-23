package service

import (
	"context"

	"proxydeck/internal/daemon"
	"proxydeck/internal/model"
	"proxydeck/internal/sys"
	"proxydeck/internal/tracker"
)

// ConnectionService exposes live connections, process termination, logs, and throughput history.
// Automatically delegates to proxydeck-helper when the daemon is running.
type ConnectionService struct {
	tracker *tracker.Tracker
	helper  *daemon.Client
}

func NewConnectionService(trk *tracker.Tracker, helper *daemon.Client) *ConnectionService {
	return &ConnectionService{tracker: trk, helper: helper}
}

func (s *ConnectionService) ListActive() []model.ActiveConnection {
	if s.helper != nil && s.helper.IsRunning() {
		if snap, err := s.helper.GetTelemetry(context.Background()); err == nil {
			return snap.Connections
		}
	}
	return s.tracker.ActiveList()
}

func (s *ConnectionService) CloseConnection(id string) bool {
	if s.helper != nil && s.helper.IsRunning() {
		if ok, err := s.helper.CloseConnection(context.Background(), id); err == nil {
			return ok
		}
	}
	return s.tracker.Close(id)
}

func (s *ConnectionService) CloseAll() int {
	if s.helper != nil && s.helper.IsRunning() {
		if n, err := s.helper.CloseAllConnections(context.Background()); err == nil {
			return n
		}
	}
	return s.tracker.CloseAll()
}

func (s *ConnectionService) KillProcess(pid int) (int, error) {
	if s.helper != nil && s.helper.IsRunning() {
		return s.helper.KillProcess(context.Background(), pid)
	}
	closed := s.tracker.CloseByPID(pid)
	if pid > 0 {
		if err := sys.KillProcess(pid); err != nil {
			return closed, err
		}
	}
	return closed, nil
}

func (s *ConnectionService) ListLogs() []model.ConnectionLog {
	if s.helper != nil && s.helper.IsRunning() {
		if logs, err := s.helper.ListConnLogs(context.Background()); err == nil {
			return logs
		}
	}
	return s.tracker.ListLogs()
}

func (s *ConnectionService) ClearLogs() {
	if s.helper != nil && s.helper.IsRunning() {
		_ = s.helper.ClearConnLogs(context.Background())
		return
	}
	s.tracker.ClearLogs()
}

func (s *ConnectionService) GetTrafficHistory(rangeKey string) []model.TrafficPoint {
	if s.helper != nil && s.helper.IsRunning() {
		if hist, err := s.helper.GetTrafficHistory(context.Background(), rangeKey); err == nil {
			return hist
		}
	}
	return s.tracker.GetTrafficHistory(rangeKey)
}
