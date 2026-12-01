package main

// A durable result for writes whose reply can be lost while the relay changes
// processes. A started receipt is never replayed automatically: the action may
// have reached tmux or an external CLI before the process stopped.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

type writeReceipt struct {
	Action       string          `json:"action"`
	Hash         string          `json:"hash"`
	Status       string          `json:"status"`
	Result       json.RawMessage `json:"result,omitempty"`
	Error        string          `json:"error,omitempty"`
	At           int64           `json:"at"`
	ClientOrigin string          `json:"client_origin,omitempty"`
	ClientAgent  string          `json:"client_agent,omitempty"`
}

type writeReceiptStore struct {
	Version int                     `json:"v"`
	Items   map[string]writeReceipt `json:"items"`
}

func writeReceiptPath() string {
	return filepath.Join(filepath.Dir(deviceFile()), "remote-write-results.json")
}

func withWriteReceipts(fn func(*writeReceiptStore) (bool, error)) error {
	path := writeReceiptPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	s := writeReceiptStore{Version: 1, Items: map[string]writeReceipt{}}
	if data, err := os.ReadFile(path); err == nil {
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	if s.Items == nil {
		s.Items = map[string]writeReceipt{}
	}
	changed, err := fn(&s)
	if err != nil || !changed {
		return err
	}
	cutoff := time.Now().Add(-30 * 24 * time.Hour).UnixMilli()
	for key, rec := range s.Items {
		if rec.Status == "done" && rec.At < cutoff {
			delete(s.Items, key)
		}
	}
	data, err := json.Marshal(s)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".write-results-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return err
	}
	if dir, err := os.Open(filepath.Dir(path)); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}
	return nil
}

func receiptKey(device, op string) string { return device + ":" + op }

func beginWriteReceipt(device, op, action string, args json.RawMessage) (writeReceipt, bool, error) {
	return beginWriteReceiptWithSource(device, op, action, args, writeClient{})
}

func beginWriteReceiptWithSource(device, op, action string, args json.RawMessage, client writeClient) (writeReceipt, bool, error) {
	client = normalizeWriteClient(client)
	hash := sha256.Sum256(append([]byte(action+":"), args...))
	wantHash := hex.EncodeToString(hash[:])
	var found writeReceipt
	var replay bool
	err := withWriteReceipts(func(s *writeReceiptStore) (bool, error) {
		key := receiptKey(device, op)
		if existing, ok := s.Items[key]; ok {
			if existing.Hash != wantHash || existing.Action != action {
				return false, errors.New("client_op reused for another write")
			}
			found, replay = existing, true
			return false, nil
		}
		found = writeReceipt{Action: action, Hash: wantHash, Status: "started", At: time.Now().UnixMilli(),
			ClientOrigin: client.Origin, ClientAgent: client.Agent}
		s.Items[key] = found
		return true, nil
	})
	return found, replay, err
}

func finishWriteReceipt(device, op string, result any, actionErr error) error {
	return withWriteReceipts(func(s *writeReceiptStore) (bool, error) {
		key := receiptKey(device, op)
		rec, ok := s.Items[key]
		if !ok {
			return false, errors.New("write receipt disappeared")
		}
		rec.Status = "done"
		if actionErr != nil {
			rec.Error = actionErr.Error()
		} else {
			body, err := json.Marshal(result)
			if err != nil {
				return false, err
			}
			rec.Result = body
		}
		s.Items[key] = rec
		return true, nil
	})
}

func discardWriteReceipt(device, op string) error {
	return withWriteReceipts(func(s *writeReceiptStore) (bool, error) {
		delete(s.Items, receiptKey(device, op))
		return true, nil
	})
}

func readWriteReceipt(device string, args json.RawMessage) (any, error) {
	var query struct {
		ClientOp string `json:"client_op"`
	}
	if json.Unmarshal(args, &query) != nil || !clientOpPattern.MatchString(query.ClientOp) {
		return nil, errors.New("invalid client_op")
	}
	var rec writeReceipt
	var ok bool
	err := withWriteReceipts(func(s *writeReceiptStore) (bool, error) {
		rec, ok = s.Items[receiptKey(device, query.ClientOp)]
		return false, nil
	})
	if err != nil {
		return nil, err
	}
	if !ok {
		return map[string]any{"status": "unknown"}, nil
	}
	result := map[string]any{"status": rec.Status, "action": rec.Action, "result": rec.Result, "error": rec.Error}
	if rec.ClientOrigin != "" {
		result["client_origin"] = rec.ClientOrigin
	}
	if rec.ClientAgent != "" {
		result["client_agent"] = rec.ClientAgent
	}
	return result, nil
}
