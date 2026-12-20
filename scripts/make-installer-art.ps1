# Generates the NSIS installer artwork (24-bit BMP, as NSIS requires):
#   src-tauri/installer/sidebar.bmp  welcome/finish page sidebar (164x314 at 2x)
#   src-tauri/installer/header.bmp   header of the other pages   (150x57  at 2x)
# Usage: powershell -ExecutionPolicy Bypass -File scripts/make-installer-art.ps1
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'src-tauri\installer'
New-Item -ItemType Directory -Force $out | Out-Null
$icon = [System.Drawing.Image]::FromFile((Join-Path $root 'assets\icon.png'))

function C([string]$hex) { [System.Drawing.ColorTranslator]::FromHtml($hex) }
# The palette the app extracts in its demo: the brand set.
$swatches = @('#7C5CFF', '#E8735A', '#F6C177', '#8C5A7A', '#1B2A4A')

function New-Canvas($w, $h) {
  $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.InterpolationMode = 'HighQualityBicubic'
  $g.TextRenderingHint = 'AntiAliasGridFit'
  return $bmp, $g
}
function Round-Rect($x, $y, $w, $h, $r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure(); return $p
}
function Save-Bmp($bmp, $name) {
  $bmp.Save((Join-Path $out $name), [System.Drawing.Imaging.ImageFormat]::Bmp)
}

# ---------------------------------------------------------------- sidebar 328x628
$W = 328; $H = 628
$bmp, $g = New-Canvas $W $H
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point 0, $H), (C '#1d1830'), (C '#101018')
$g.FillRectangle($bg, 0, 0, $W, $H)
# soft violet glow behind the icon
$glow = New-Object System.Drawing.Drawing2D.GraphicsPath
$glow.AddEllipse(-60, 20, 448, 360)
$gb = New-Object System.Drawing.Drawing2D.PathGradientBrush $glow
$gb.CenterColor = [System.Drawing.Color]::FromArgb(90, 124, 92, 255)
$gb.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 124, 92, 255))
$g.FillPath($gb, $glow)

$g.DrawImage($icon, 92, 96, 144, 144)
$font = New-Object System.Drawing.Font 'Segoe UI Semibold', 40, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$sub = New-Object System.Drawing.Font 'Segoe UI', 19, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$center = New-Object System.Drawing.StringFormat
$center.Alignment = 'Center'
$g.DrawString('Snapette', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0, 262, $W, 56), $center)
$g.DrawString('Palettes from your screen', $sub, (New-Object System.Drawing.SolidBrush (C '#a9a6c4')), (New-Object System.Drawing.RectangleF 0, 316, $W, 30), $center)

# swatch row, like a captured palette
$sw = 44; $gap = 8; $total = $swatches.Count * $sw + ($swatches.Count - 1) * $gap
$x = ($W - $total) / 2
foreach ($hex in $swatches) {
  $path = Round-Rect $x 392 $sw 64 10
  $g.FillPath((New-Object System.Drawing.SolidBrush (C $hex)), $path)
  $g.DrawPath((New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(40, 255, 255, 255)), 1.5), $path)
  $x += $sw + $gap
}
$mono = New-Object System.Drawing.Font 'Consolas', 15, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
$g.DrawString('#7C5CFF  #E8735A  #F6C177', $mono, (New-Object System.Drawing.SolidBrush (C '#77748f')), (New-Object System.Drawing.RectangleF 0, 470, $W, 24), $center)

# bottom gradient band
$band = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $W, 0), (C '#7C5CFF'), (C '#F6C177')
$blend = New-Object System.Drawing.Drawing2D.ColorBlend 3
$blend.Colors = @((C '#7C5CFF'), (C '#E8735A'), (C '#F6C177'))
$blend.Positions = @(0.0, 0.5, 1.0)
$band.InterpolationColors = $blend
$g.FillRectangle($band, 0, $H - 10, $W, 10)
$g.Dispose(); Save-Bmp $bmp 'sidebar.bmp'; $bmp.Dispose()

# ---------------------------------------------------------------- header 300x114
# The header sits at the right of a white strip, so keep it light with the mark and a swatch row.
$W = 300; $H = 114
$bmp, $g = New-Canvas $W $H
$g.Clear([System.Drawing.Color]::White)
$sw = 26; $gap = 6; $x = $W - 22 - ($swatches.Count * $sw + ($swatches.Count - 1) * $gap)
foreach ($hex in $swatches) {
  $g.FillPath((New-Object System.Drawing.SolidBrush (C $hex)), (Round-Rect $x 38 $sw 38 7))
  $x += $sw + $gap
}
$g.DrawImage($icon, $x - ($swatches.Count * ($sw + $gap)) - 64, 29, 56, 56)
$g.Dispose(); Save-Bmp $bmp 'header.bmp'; $bmp.Dispose()
$icon.Dispose()
Write-Output "wrote $out\sidebar.bmp, header.bmp"
