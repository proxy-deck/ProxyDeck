package service

import (
	"context"
	"log/slog"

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
	slog.Info("closing connection", "conn_id", id)
	if s.helper != nil && s.helper.IsRunning() {
		if ok, err := s.helper.CloseConnection(context.Background(), id); err == nil {
			return ok
		}
	}
	return s.tracker.Close(id)
}

func (s *ConnectionService) CloseAll() int {
	slog.Info("closing all connections")
	if s.helper != nil && s.helper.IsRunning() {
		if n, err := s.helper.CloseAllConnections(context.Background()); err == nil {
			return n
		}
	}
	return s.tracker.CloseAll()
}

func (s *ConnectionService) KillProcess(pid int) (int, error) {
	slog.Info("killing process connections", "pid", pid)
	if s.helper != nil && s.helper.IsRunning() {
		return s.helper.KillProcess(context.Background(), pid)
	}
	closed := s.tracker.CloseByPID(pid)
	if pid > 0 {
		if err := sys.KillProcess(pid); err != nil {
			slog.Error("kill process failed", "pid", pid, "error", err)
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

func (s *ConnectionService) QueryLogs(q model.ConnectionLogQuery) model.ConnectionLogPage {
	if s.helper != nil && s.helper.IsRunning() {
		if page, err := s.helper.QueryConnLogs(context.Background(), q); err == nil {
			return page
		}
	}
	return s.tracker.QueryLogs(q)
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

func (s *ConnectionService) ResetTrafficStats() {
	slog.Info("resetting cumulative traffic stats")
	if s.helper != nil && s.helper.IsRunning() {
		_ = s.helper.ResetTrafficStats(context.Background())
		return
	}
	s.tracker.ResetTrafficStats()
}
