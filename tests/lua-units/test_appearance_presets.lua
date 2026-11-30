local presets = dofile('wezterm-x/lua/config/appearance-presets.lua').presets
assert(presets.opaque.appearance.text_background_opacity == 1.0)
assert(presets.frosted.appearance.text_background_opacity == 0.28)

local function rgb(color)
  local hex = color:match('^#(%x%x%x%x%x%x)$')
  if hex then
    local channels = {}
    for offset = 1, 5, 2 do
      channels[#channels + 1] = tonumber(hex:sub(offset, offset + 1), 16) / 255
    end
    return channels, 1
  end
  local r, g, b, alpha = color:match('^rgba%((%d+),(%d+),(%d+),([%d.]+)%)$')
  assert(r, 'unsupported color: ' .. color)
  return { tonumber(r) / 255, tonumber(g) / 255, tonumber(b) / 255 }, tonumber(alpha)
end

local function composite(foreground, alpha, background)
  local out = {}
  for i = 1, 3 do out[i] = foreground[i] * alpha + background[i] * (1 - alpha) end
  return out
end

local function luminance(color)
  local out = 0
  local weights = { 0.2126, 0.7152, 0.0722 }
  for i, channel in ipairs(color) do
    local linear = channel <= 0.04045 and channel / 12.92 or ((channel + 0.055) / 1.055) ^ 2.4
    out = out + linear * weights[i]
  end
  return out
end

local function contrast(first, second)
  local a, b = luminance(first), luminance(second)
  if a < b then a, b = b, a end
  return (a + 0.05) / (b + 0.05)
end

local ink = assert(rgb('#06121b'))
for name, preset in pairs(presets) do
  local active = assert(preset.palette.tab_active_bg)
  local foreground_color = assert(preset.palette.tab_active_fg, name .. ': missing active foreground')
  local foreground = assert(rgb(foreground_color))
  for i = 1, 3 do assert(foreground[i] == ink[i], name .. ': active foreground must use dark ink') end
  local color, alpha = rgb(active)
  for _, wallpaper in ipairs({ { 0, 0, 0 }, { 1, 1, 1 } }) do
    local ratio = contrast(foreground, composite(color, alpha, wallpaper))
    assert(ratio >= 4.5, string.format('%s: active tab contrast %.2f < 4.5', name, ratio))
  end
end
print('appearance-presets: active-tab contrast passed')
