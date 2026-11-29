-- Handler registry for WezTerm-layer bindings. Every id in
-- commands/manifest.json with `binding.handler` resolves to exactly one
-- factory below; the factory receives optional `binding_args` (static,
-- declared in manifest) and `hotkey_args` (per-hotkey, e.g. Alt+N gets
-- args = N) and returns a wezterm action / action_callback.
--
-- This is the single source of truth for "what does this shortcut do?".
-- The manifest owns (id, key, args); Lua owns (handler, behavior); the
-- user's local/keybindings.lua only rewires (id -> key).

local path_sep = package.config:sub(1, 1)

local function join_path(...)
  return table.concat({ ... }, path_sep)
end

local module_dir = join_path(rawget(_G, 'WEZTERM_RUNTIME_DIR') or '.', 'lua', 'ui')
local common = dofile(join_path(module_dir, 'common.lua'))
local actions = dofile(join_path(module_dir, 'actions.lua'))

local M = {}

function M.new(ctx)
  local wezterm = ctx.wezterm
  local constants = ctx.constants
  local logger = ctx.logger
  local host = ctx.host
  local workspace = ctx.workspace

  local handlers = {}

  -- ── Font size (triggers layout heal after zoom) ───────
  -- Use Multiple so the unit-variant font action stays a first-class
  -- KeyAssignment (config.keys / Multiple), not something we pass through
  -- window:perform_action — that path rejects DecreaseFontSize on some
  -- WezTerm builds with "… is not a valid action".

  local function font_size_with_heal(font_action)
    return wezterm.action.Multiple {
      font_action,
      wezterm.action_callback(function(_, pane)
        local heal = rawget(_G, '__WEZTERM_LAYOUT_HEAL')
        if heal and heal.schedule then
          heal.schedule(pane)
        end
      end),
    }
  end

  handlers['window.font-size-increase'] = function()
    return font_size_with_heal(wezterm.action.IncreaseFontSize)
  end

  handlers['window.font-size-decrease'] = function()
    return font_size_with_heal(wezterm.action.DecreaseFontSize)
  end

  handlers['window.font-size-reset'] = function()
    return font_size_with_heal(wezterm.action.ResetFontSize)
  end

  -- ── Tabs ──────────────────────────────────────────────

  handlers['tabs.activate_relative'] = function(binding_args)
    local delta = (binding_args and binding_args.delta) or 1
    return wezterm.action.ActivateTabRelative(delta)
  end

  handlers['tabs.activate_by_index'] = function(_, hotkey_args)
    local index = tonumber(hotkey_args) or 1
    return wezterm.action.ActivateTab(index - 1)
  end

  handlers['tabs.overflow_picker'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('tab_visibility')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        -- Press path is intentionally free of snapshot / prefetch work.
        -- Continuous maintenance lives on update-status (items snapshot
        -- + tab-overflow-prefetch-build.sh). Menu.sh only reads the
        -- warm cache, stamps is_current / warm-cold, and opens the picker.
        logger.info('tab_visibility', 'forwarding Alt+x to tmux-backed pane', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Alt+x', '\x1b[20103~', logger, 'tab_visibility', workspace_name, trace_id)
        return
      end
      actions.tmux_only_shortcut(window, logger, 'Alt+x', trace_id)
    end)
  end

  -- ── Panes ─────────────────────────────────────────────

  -- F2 → tmux User5 (`\e[20104~`). Scratch shell as a floating pane over
  -- the top of the focused pane; F2 again focuses / closes it.
  handlers['pane.scratch_float'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('workspace')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        logger.info('workspace', 'forwarding F2 scratch-float to tmux', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'F2', '\x1b[20104~', logger, 'workspace', workspace_name, trace_id)
        return
      end
      actions.tmux_only_shortcut(window, logger, 'F2', trace_id)
    end)
  end

  handlers['pane.rotate_next'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('command_panel')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        logger.info('command_panel', 'forwarding Alt+o to tmux-backed pane', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Alt+o', '\x1bo', logger, 'command_panel', workspace_name, trace_id)
        return
      end
      actions.tmux_only_shortcut(window, logger, 'Alt+o', trace_id)
    end)
  end

  -- ── Command palette ───────────────────────────────────

  handlers['command_palette.open'] = function()
    return wezterm.action_callback(function(window, pane)
      local workspace_name = common.active_workspace_name(window)
      local trace_id = logger.trace_id('command_panel')
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      local foreground_process = common.foreground_process_basename(pane)

      if tmux_backed then
        -- Toggle handshake: tmux's user-keys translation consumes the
        -- forwarded \x1b[20099~ (-> User0) at the client level when a
        -- popup is up, so a second Ctrl+Shift+P never re-fires
        -- bind-key. tmux-command-menu.sh writes a flag file under the
        -- LOCALAPPDATA wezterm-runtime state dir for the lifetime of
        -- the popup; if we see it, route this press to
        -- `tmux display-popup -C` directly via wsl.exe (out-of-band,
        -- not via pty bytes) so the close path bypasses the user-key
        -- mechanism entirely.
        local local_app_data = os.getenv('LOCALAPPDATA')
        if local_app_data and local_app_data ~= '' then
          local flag_path = local_app_data .. '\\wezterm-runtime\\state\\command-panel\\popup-open.flag'
          local flag = io.open(flag_path, 'r')
          if flag then
            flag:close()
            local distro = common.wsl_distro_from_domain(pane:get_domain_name())
              or common.wsl_distro_from_domain(constants.default_domain)
            if distro then
              logger.info('command_panel', 'closing existing command palette popup via display-popup -C', common.merge_fields(trace_id, {
                decision_path = decision_path,
                distro = distro,
                workspace = workspace_name,
              }))
              local close_args = { 'wsl.exe', '-d', distro, '--', 'tmux', 'display-popup', '-C' }
              local ok, err = pcall(wezterm.background_child_process, close_args)
              if not ok then
                logger.error('command_panel', 'background_child_process for display-popup -C failed', common.merge_fields(trace_id, {
                  error = err,
                }))
              end
              return
            end
            logger.warn('command_panel', 'cannot resolve WSL distro for display-popup -C; falling back to forward', common.merge_fields(trace_id, {
              workspace = workspace_name,
            }))
          end
        end

        logger.info('command_panel', 'forwarding Ctrl+Shift+P to tmux command palette via tmux user-key transport', common.merge_fields(trace_id, {
          decision_path = decision_path,
          transport = 'User0',
          foreground_process = foreground_process,
          workspace = workspace_name,
          domain = pane:get_domain_name(),
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Ctrl+Shift+P', '\x1b[20099~', logger, 'command_panel', workspace_name, trace_id)
        return
      end

      logger.info('command_panel', 'falling back to wezterm native command palette', common.merge_fields(trace_id, {
        decision_path = 'wezterm_native_palette',
        foreground_process = foreground_process,
        workspace = workspace_name,
        domain = pane:get_domain_name(),
      }))
      window:perform_action(wezterm.action.ActivateCommandPalette, pane)
    end)
  end

  handlers['command_palette.chord_prefix'] = function()
    return wezterm.action_callback(function(window, pane)
      local workspace_name = common.active_workspace_name(window)
      local trace_id = logger.trace_id('command_panel')
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      local foreground_process = common.foreground_process_basename(pane)

      if tmux_backed then
        logger.info('command_panel', 'forwarding Ctrl+k to tmux chord handler', common.merge_fields(trace_id, {
          decision_path = decision_path,
          foreground_process = foreground_process,
          workspace = workspace_name,
          domain = pane:get_domain_name(),
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Ctrl+k', '\x0b', logger, 'command_panel', workspace_name, trace_id)
        return
      end

      logger.warn('command_panel', 'shortcut requires tmux in current pane', common.merge_fields(trace_id, {
        foreground_process = foreground_process,
        workspace = workspace_name,
      }))
      window:toast_notification('WezTerm', 'Ctrl+k chords are only available when the current pane is running tmux', nil, 3000)
    end)
  end

  handlers['command_palette.open_native'] = function()
    return wezterm.action.ActivateCommandPalette
  end

  -- F5 → tmux User3 (`\e[20102~`). Same refresh-current-window path as
  -- the command palette accelerator `r` (heal + respawn focused pane).
  handlers['session.refresh_current_window'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('workspace')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        logger.info('workspace', 'forwarding F5 refresh-current-window to tmux', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'F5', '\x1b[20102~', logger, 'workspace', workspace_name, trace_id)
        return
      end
      actions.tmux_only_shortcut(window, logger, 'F5', trace_id)
    end)
  end

  -- ── Agent CLI ─────────────────────────────────────────

  -- Names that pane:get_foreground_process_name() may report when a
  -- supported agent CLI is the foreground process directly under WezTerm
  -- (i.e. without an intervening tmux). Profile commands live in
  -- `constants.managed_cli.profiles`; this list mirrors them so the
  -- detection path stays in sync if a new profile is added.
  local agent_cli_basenames = { claude = true, codex = true, grok = true, agy = true }

  handlers['agent.new_conversation'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('agent_cli')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        -- Tmux owns the smart switch via `bind-key -n C-n` in tmux.conf;
        -- it inspects `pane_current_command` of the tmux pane that
        -- actually has the agent in front. Forward the byte and let it
        -- decide whether to stage `/new` + Enter or inject `clear` + Enter.
        logger.info('agent_cli', 'forwarding Ctrl+n to tmux-backed pane', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Ctrl+n', '\x0e', logger, 'agent_cli', workspace_name, trace_id)
        return
      end
      local foreground_process = common.foreground_process_basename(pane)
      if foreground_process and agent_cli_basenames[foreground_process:lower()] then
        logger.info('agent_cli', 'sending /new (staged) to non-tmux agent CLI pane', common.merge_fields(trace_id, {
          decision_path = decision_path,
          foreground_process = foreground_process,
          workspace = workspace_name,
        }))
        window:perform_action(wezterm.action.SendString('/new'), pane)
        pcall(wezterm.run_child_process, { 'sleep', '0.1' })
        window:perform_action(wezterm.action.SendString('\r'), pane)
        return
      end
      -- Non-agent panes: inject `clear` + Enter (shell clear). Default
      -- allowlists must keep category agent_cli enabled or the forward /
      -- match rows never reach wezterm.log.
      logger.info('agent_cli', 'Ctrl+n injecting clear on non-tmux non-agent pane', common.merge_fields(trace_id, {
        decision_path = decision_path,
        foreground_process = foreground_process,
        workspace = workspace_name,
      }))
      window:perform_action(wezterm.action.SendString('clear\r'), pane)
    end)
  end

  -- Ctrl+Shift+n → tmux User6 (`\e[20105~`). Cold-respawn blank agent
  -- process (unpin + --fresh-agent). Non-agent panes are a logged no-op
  -- on the tmux side; outside tmux there is nothing to respawn.
  handlers['agent.fresh_process'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('agent_cli')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        logger.info('agent_cli', 'forwarding Ctrl+Shift+n to tmux-backed pane', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(
          wezterm,
          window,
          pane,
          'Ctrl+Shift+n',
          '\x1b[20105~',
          logger,
          'agent_cli',
          workspace_name,
          trace_id
        )
        return
      end
      logger.info('agent_cli', 'Ctrl+Shift+n ignored outside tmux (no agent pane to respawn)', common.merge_fields(trace_id, {
        decision_path = decision_path,
        domain = pane:get_domain_name(),
        workspace = workspace_name,
      }))
    end)
  end

  -- ── VS Code ───────────────────────────────────────────

  handlers['vscode.open_current_dir'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('vscode')
      local cwd = common.file_path_from_cwd(pane:get_current_working_dir())
      local workspace_name = common.active_workspace_name(window)
      local foreground_process = common.foreground_process_basename(pane)
      local runtime_mode = constants.runtime_mode or 'hybrid-wsl'
      local distro = common.wsl_distro_from_domain(pane:get_domain_name()) or common.wsl_distro_from_domain(constants.default_domain)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)

      if tmux_backed then
        logger.info('vscode', 'forwarding Alt+v to tmux-backed pane', common.merge_fields(trace_id, {
          cwd = cwd,
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          foreground_process = foreground_process,
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Alt+v', '\x1bv', logger, 'vscode', workspace_name, trace_id)
        return
      end

      if foreground_process == 'tmux' and (not cwd or cwd == '/') then
        logger.info('vscode', 'forwarding Alt+v to pane fallback', common.merge_fields(trace_id, {
          cwd = cwd,
          domain = pane:get_domain_name(),
          foreground_process = foreground_process,
        }))
        window:perform_action(wezterm.action.SendString '\x1bv', pane)
        return
      end

      if runtime_mode == 'hybrid-wsl' and distro and common.is_windows_host_path(cwd) then
        logger.info('vscode', 'forwarding Alt+v to pane fallback', common.merge_fields(trace_id, {
          cwd = cwd,
          domain = pane:get_domain_name(),
          foreground_process = foreground_process,
        }))
        window:perform_action(wezterm.action.SendString '\x1bv', pane)
        return
      end

      actions.open_current_dir_in_vscode(wezterm, window, pane, constants, logger, trace_id, host)
    end)
  end

  -- ── Worktree ──────────────────────────────────────────

  handlers['worktree.picker'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('workspace')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        logger.info('workspace', 'forwarding Alt+g to tmux-backed pane', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Alt+g', '\x1bg', logger, 'workspace', workspace_name, trace_id)
        return
      end
      actions.tmux_only_shortcut(window, logger, 'Alt+g', trace_id)
    end)
  end

  handlers['worktree.cycle_next'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('workspace')
      local workspace_name = common.active_workspace_name(window)
      local tmux_backed, decision_path = actions.is_tmux_backed_pane(constants, window, pane)
      if tmux_backed then
        logger.info('workspace', 'forwarding Alt+Shift+g to tmux-backed pane', common.merge_fields(trace_id, {
          decision_path = decision_path,
          domain = pane:get_domain_name(),
          workspace = workspace_name,
        }))
        actions.forward_shortcut_to_pane(wezterm, window, pane, 'Alt+Shift+g', '\x1bG', logger, 'workspace', workspace_name, trace_id)
        return
      end
      actions.tmux_only_shortcut(window, logger, 'Alt+Shift+g', trace_id)
    end)
  end

  -- ── Chrome debug ──────────────────────────────────────

  handlers['chrome.open_debug_profile'] = function(binding_args)
    local headless = true
    if binding_args and binding_args.headless ~= nil then
      headless = binding_args.headless and true or false
    end
    return wezterm.action_callback(function(window)
      local trace_id = logger.trace_id('chrome')
      actions.open_debug_chrome(wezterm, window, constants, logger, trace_id, host, headless)
    end)
  end

  -- ── Link ──────────────────────────────────────────────

  handlers['link.open_in_viewport'] = function()
    return actions.link_quick_select_action(wezterm, logger, constants, host)
  end

  -- ── Workspace ─────────────────────────────────────────

  handlers['workspace.switch'] = function(binding_args)
    local name = (binding_args and binding_args.name) or 'default'
    if name == 'default' then
      return wezterm.action.SwitchToWorkspace { name = 'default' }
    end
    return wezterm.action_callback(function(window, pane)
      workspace.open(window, pane, name)
    end)
  end

  handlers['workspace.cycle_next'] = function()
    return wezterm.action.SwitchWorkspaceRelative(1)
  end

  handlers['workspace.close_current'] = function()
    return wezterm.action.Confirmation {
      message = '🛑 Close the current workspace?',
      action = wezterm.action_callback(function(window, pane)
        workspace.close(window, pane)
      end),
    }
  end

  -- ── Application ───────────────────────────────────────

  handlers['app.quit'] = function()
    return wezterm.action.QuitApplication
  end

  -- ── Clipboard ─────────────────────────────────────────

  handlers['clipboard.copy_or_sigint'] = function()
    return wezterm.action_callback(function(window, pane)
      local has_selection = window:get_selection_text_for_pane(pane) ~= ''
      if has_selection then
        window:perform_action(wezterm.action.CopyTo 'Clipboard', pane)
        window:perform_action(wezterm.action.ClearSelection, pane)
      else
        window:perform_action(wezterm.action.SendString '\003', pane)
      end
    end)
  end

  handlers['clipboard.copy_selection_strict'] = function()
    return wezterm.action_callback(function(window, pane)
      local has_selection = window:get_selection_text_for_pane(pane) ~= ''
      if has_selection then
        window:perform_action(wezterm.action.CopyTo 'Clipboard', pane)
        window:perform_action(wezterm.action.ClearSelection, pane)
      else
        window:perform_action(wezterm.action.SendKey { key = 'c', mods = 'CTRL|SHIFT' }, pane)
      end
    end)
  end

  handlers['clipboard.paste_smart'] = function()
    return wezterm.action_callback(function(window, pane)
      local trace_id = logger.trace_id('clipboard')
      actions.paste_clipboard_or_image_path(wezterm, window, pane, constants, logger, trace_id, host)
    end)
  end

  handlers['clipboard.paste_plain'] = function()
    return wezterm.action.PasteFrom 'Clipboard'
  end

  return {
    get = function(name, binding_args, hotkey_args)
      local factory = handlers[name]
      if not factory then return nil end
      return factory(binding_args, hotkey_args)
    end,
    has = function(name)
      return handlers[name] ~= nil
    end,
  }
end

return M
