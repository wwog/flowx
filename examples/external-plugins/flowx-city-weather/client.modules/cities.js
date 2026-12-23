export const presets = [
  ['北京', 39.90, 116.41], ['上海', 31.23, 121.47], ['广州', 23.13, 113.26],
  ['深圳', 22.54, 114.06], ['成都', 30.57, 104.07], ['杭州', 30.27, 120.15],
].map(([name, latitude, longitude]) => ({ name, latitude, longitude }))
