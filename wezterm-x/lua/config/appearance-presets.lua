-- appearance-presets.lua
--
-- WezTerm window appearance. tmux inherits the selected terminal's background.
--
-- The preset is selected by WEZTERM_APPEARANCE_PRESET in local/shared.env.
--
-- Pure table module (no `wezterm` calls) so lua-precheck's mocked wezterm can
-- still dofile constants.lua. Full model + rationale: docs/appearance-presets.md.

local M = {}

-- Default when shared.env does not set WEZTERM_APPEARANCE_PRESET.
M.default = 'opaque'

M.presets = {
  -- Solid window and cream tab bar.
  opaque = {
    appearance = {
      window_background_opacity = 1.0,
      text_background_opacity = 1.0,
      win32_system_backdrop = nil,
      front_end = nil,
    },
    palette = {
      tab_bar_background = '#f1f0e9',
      tab_inactive_bg = '#f1f0e9',
      -- Keep in lockstep with constants.lua `tab_active_bg` (Tailwind
      -- cyan-500; focus must stay heavier than the ambient sky-200 wash).
      tab_active_bg = '#06b6d4',
      tab_active_fg = '#06121b',
      tab_hover_bg = '#e2dbcd',
    },
  },

  -- Frosted glass: translucent window + Windows 11 acrylic blur, with a
  -- tab bar that dissolves into the frost.
  -- Acrylic only shows at a LOW window_background_opacity over the light
  -- background; do NOT set front_end (OpenGL does not compose the acrylic).
  frosted = {
    appearance = {
      window_background_opacity = 0.4,
      text_background_opacity = 0.28,
      win32_system_backdrop = 'Acrylic',
      front_end = nil,
    },
    palette = {
      -- strip / inactive tab / right-status segments dissolve into the frost;
      -- the active chip stays nearly solid so dark ink survives any wallpaper.
      tab_bar_background = 'rgba(0,0,0,0)',
      tab_inactive_bg = 'rgba(0,0,0,0)',
      tab_active_bg = 'rgba(6,182,212,0.92)', -- cyan-500
      tab_active_fg = '#06121b',
      tab_hover_bg = 'rgba(6,182,212,0.18)',
    },
  },
}

function M.resolve(name)
  if name and M.presets[name] then
    return M.presets[name], name
  end
  return M.presets[M.default], M.default
end

return M
