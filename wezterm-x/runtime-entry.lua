local wezterm = require 'wezterm'
local config = wezterm.config_builder()
local path_sep = package.config:sub(1, 1)

local function join_path(...)
  return table.concat({ ... }, path_sep)
end

local runtime_dir = rawget(_G, 'WEZTERM_RUNTIME_DIR')
if not runtime_dir or runtime_dir == '' then
  runtime_dir = join_path(wezterm.config_dir, '.wezterm-x')
end

local function load_module(name)
  return dofile(join_path(runtime_dir, 'lua', name .. '.lua'))
end

local constants = load_module 'constants'
local minimal_ui = load_module 'minimal_ui'
local logger = load_module('logger').new {
  wezterm = wezterm,
  constants = constants,
}

config.debug_key_events = constants.diagnostics
  and constants.diagnostics.wezterm
  and constants.diagnostics.wezterm.debug_key_events == true
  or false

minimal_ui.apply {
  wezterm = wezterm,
  config = config,
  constants = constants,
  runtime_dir = runtime_dir,
}

-- Canary probe: when bootstrap lives under …/wezterm-runtime/canary/,
-- write healthy.stamp as soon as the GUI process starts so
-- scripts/dev/wezterm-canary.sh --auto can promote without a human click.
-- If canary/auto-quit.flag exists (--auto creates it; --launch does not),
-- quit this isolated process shortly after the stamp so the probe window
-- does not linger.
do
  local config_dir = wezterm.config_dir or ''
  local is_canary = config_dir:match('[/\\]canary[/\\]?$') ~= nil
    or config_dir:match('[/\\]canary$') ~= nil
  if is_canary then
    wezterm.on('gui-startup', function()
      local stamp = join_path(config_dir, 'healthy.stamp')
      local fd = io.open(stamp, 'wb')
      if not fd then
        if logger and logger.warn then
          logger.warn('canary', 'failed to write healthy.stamp', { path = stamp })
        end
        return
      end
      local ts = tostring(os.time())
      fd:write('ok=1\n')
      fd:write('ts=' .. ts .. '\n')
      fd:write('config_dir=' .. config_dir .. '\n')
      fd:close()
      if logger and logger.info then
        logger.info('canary', 'wrote healthy.stamp', { path = stamp })
      end

      local quit_flag = join_path(config_dir, 'auto-quit.flag')
      local qfd = io.open(quit_flag, 'rb')
      if not qfd then
        return
      end
      qfd:close()
      -- Brief delay so the waiter can observe the stamp before this
      -- --always-new-process instance exits.
      if wezterm.time and wezterm.time.call_after then
        wezterm.time.call_after(0.6, function()
          local ok_gui, windows = pcall(function()
            return wezterm.gui.gui_windows()
          end)
          if not ok_gui or type(windows) ~= 'table' then
            return
          end
          for _, gui_win in ipairs(windows) do
            pcall(function()
              local pane = gui_win:active_pane()
              gui_win:perform_action(wezterm.action.QuitApplication, pane)
            end)
          end
        end)
      end
    end)
  end
end

return config
