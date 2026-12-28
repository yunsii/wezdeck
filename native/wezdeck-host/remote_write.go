package main

// Writes into sessions and tickets, the one place they run. Two ways in:
//
//	relay (phone / tablet / a paired browser): the frame must carry an
//	  approved device's signature (verifyWrite), device = its key id
//	dispatch, domain "remote" (a browser on this computer, through the local
//	  entry wezdeck-host local's POST 127.0.0.1:35793/api/v1/remote/<action>,
//	  dispatched in-process): no device key — the entry listens on loopback
//	  and takes writes only from its allowlisted production origin, the same
//	  trust as the Windows actions it forwards (VS Code, focus); device =
//	  "local"
//
// Every guard inside the actions (one writer per pane, the 10 s desk-input
// hold, the ticket targets allowlist …) applies either way, and every write
// leaves one `event=write via=… device=…` row in relay.log.

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/strutil"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/habit"
)

var clientOpPattern = regexp.MustCompile(`^[0-9a-f-]{36}$`)
var deskRetryPattern = regexp.MustCompile(`^(someone typed at the desk [0-9]+s ago; )?retry in [0-9]+s$`)

type writeClient struct {
	Origin string
	Agent  string
}

func normalizeWriteClient(client writeClient) writeClient {
	return writeClient{Origin: strutil.Clip(printable(client.Origin), 200), Agent: strutil.Clip(printable(client.Agent), 300)}
}

func runWrite(action string, args json.RawMessage, via, device string, logf func(event, format string, args ...any)) (any, error) {
	return runWriteWithSource(action, args, via, device, writeClient{}, logf)
}

func runWriteWithSource(action string, args json.RawMessage, via, device string, client writeClient, logf func(event, format string, args ...any)) (any, error) {
	client = normalizeWriteClient(client)
	if action == "upload" {
		return runWriteBoundary(action, args, via, device, client, logf)
	}
	var meta struct {
		ClientOp string `json:"client_op"`
	}
	_ = json.Unmarshal(args, &meta)
	if !clientOpPattern.MatchString(meta.ClientOp) {
		return runWriteBoundary(action, args, via, device, client, logf)
	}
	rec, replay, err := beginWriteReceiptWithSource(device, meta.ClientOp, action, args, client)
	if err != nil {
		return nil, err
	}
	if replay {
		logf("write_replay", "via=%s action=%q device=%s op_id=%s status=%s", via, action, device, meta.ClientOp, rec.Status)
		if rec.Status != "done" {
			return nil, fmt.Errorf("write result pending: %s", meta.ClientOp)
		}
		if rec.Error != "" {
			return nil, errors.New(rec.Error)
		}
		var result any
		if err := json.Unmarshal(rec.Result, &result); err != nil {
			return nil, err
		}
		return result, nil
	}
	result, actionErr := runWriteBoundary(action, args, via, device, client, logf)
	if actionErr != nil && deskRetryPattern.MatchString(actionErr.Error()) {
		if err := discardWriteReceipt(device, meta.ClientOp); err != nil {
			return nil, fmt.Errorf("write result pending: %s", meta.ClientOp)
		}
		return result, actionErr
	}
	if err := finishWriteReceipt(device, meta.ClientOp, result, actionErr); err != nil {
		logf("write_receipt_error", "via=%s action=%q device=%s op_id=%s err=%q", via, action, device, meta.ClientOp, hostlog.ErrText(err))
		return nil, fmt.Errorf("write result pending: %s", meta.ClientOp)
	}
	return result, actionErr
}

// runWriteBoundary: the RPC boundary for writes; a session id means its
// current chat (callWithSession).
func runWriteBoundary(action string, args json.RawMessage, via, device string, client writeClient, logf func(event, format string, args ...any)) (any, error) {
	return callWithSession(args, func(a json.RawMessage) (any, error) {
		return runWriteAction(action, a, via, device, client, logf)
	})
}

func runWriteAction(action string, args json.RawMessage, via, device string, client writeClient, logf func(event, format string, args ...any)) (any, error) {
	var meta struct {
		ClientOp string `json:"client_op"`
	}
	_ = json.Unmarshal(args, &meta)
	if !clientOpPattern.MatchString(meta.ClientOp) {
		meta.ClientOp = ""
	}
	var result any
	var err error
	switch action {
	case "send":
		result, err = sendToSessionWithMeta(args, via, device, meta.ClientOp)
	case "input.metrics.record":
		result, err = recordWebInputMetrics(args, device)
	case "window.manage":
		result, err = manageWindow(args)
	case "deferred.enqueue":
		result, err = enqueueDeferredMessage(args, via, device, meta.ClientOp)
	case "deferred.policy":
		result, err = updateDeferredPolicy(args)
	case "deferred.release":
		result, err = changeDeferredMessage(args, "release")
	case "deferred.cancel":
		result, err = changeDeferredMessage(args, "cancel")
	case "key":
		result, err = keyToSessionWithOp(args, meta.ClientOp)
	case "sent.action":
		result, err = writeSentAction(args)
	case "upload":
		result, err = uploadChunk(args)
		if done, ok := result.(map[string]any); ok && done["name"] != nil {
			name, _ := done["name"].(string)
			logf("upload", "via=%s device=%s name=%s bytes=%v", via, device, uploadLogName(name), done["bytes"])
		}
		if err == nil {
			return result, nil // one log row per finished file, not per chunk
		}
	case "attach":
		result, err = attachTicket(args)
	case "clear":
		result, err = clearAttention(args)
	case "session.new":
		result, err = startNewSession(args)
	case "session.new.trust":
		result, err = approveNewSessionTrust(args)
	case "session.spawn":
		result, err = writeSessionSpawn(args)
	case "agent.profile.configure":
		result, err = configureKimiProfile(args)
	case "agent.profile.model":
		result, err = configureAgentModel(args)
	case "agent.profile.settings":
		result, err = configureAgentProfileSettings(args)
	case "repo.agent.set":
		result, err = setRepoAgentProfile(args)
	case "repo.look.set":
		result, err = setRepoLook(args)
	case "repo.retire":
		result, err = retireRepo(args)
	case "session.order":
		result, err = writeChatOrder(args)
	case "session.tags.update":
		result, err = writeSessionTags(args)
	case "session.follow_up.update":
		result, err = writeSessionFollowUp(args)
	case "session.inbox":
		result, err = writeSessionInbox(args)
	case "session.tag_color.update":
		result, err = writeSessionTagColor(args)
	case "session.tag.manage":
		result, err = manageSessionTag(args)
	case "session.delete":
		result, err = deleteGroupedSession(args)
	case "session.restart":
		result, err = restartSession(args)
	case "session.switch":
		result, err = switchConversation(args)
	case "session.open":
		result, err = startCatalogOpen(args)
	case "session.search.ask":
		result, err = startSessionAsk(args)
	case "session.handoff":
		result, err = startSessionHandoff(args)
	case "session.autotitle.update":
		result, err = updateAutoTitle(args)
	case "habit.refresh":
		result, err = habit.Refresh()
	case "habit.schedule.update":
		result, err = habit.ScheduleUpdate(args)
	case "schedule.control":
		result, err = habit.ControlScheduledTask(args)
	case "ticket.draft":
		result, err = draftTicket(args)
	case "ticket.new":
		result, err = createTicket(args)
	case "ticket.close":
		result, err = closeTicket(args)
	case "ticket.manager.start":
		result, err = startTicketManager(args)
	case "ticket.manager.park":
		result, err = parkTicketManager(args)
	case "ticket.manager.send":
		result, err = sendTicketManager(args)
	case "host.warp.set":
		result, err = setWarp(args)
	case "disk.reclaim.start":
		result, err = startDiskReclaim(args, via, device)
	case "worktree.describe":
		result, err = describeWorktree(args)
	case "worktree.recycle", "worktree.remove":
		result, err = manageWorktree(action, args)
	default:
		result, err = replyTicket(args)
	}
	source := ""
	if client.Origin != "" || client.Agent != "" {
		source = fmt.Sprintf(" client_origin=%q client_agent=%q", client.Origin, client.Agent)
	}
	if meta.ClientOp != "" {
		logf("write", "via=%s action=%q device=%s op_id=%s ok=%t err=%q%s", via, action, device, meta.ClientOp, err == nil, hostlog.ErrText(err), source)
	} else {
		logf("write", "via=%s action=%q device=%s ok=%t err=%q%s", via, action, device, err == nil, hostlog.ErrText(err), source)
	}
	return result, err
}
