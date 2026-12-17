# World Room 0.1.0 的千星适配

这不是 CSS 小屋替代图。真实三维帧沿用 World Room 的切面房屋、家具、程序化地形、卡通材质、窗口光线、日夜配色和法线/深度描边，由 Three.js r187 的 WebGL2 渲染器绘制。可拖动、缩放和还原视角；沿用原版 World Room 点家具取景（拖动不算点击），「地点」也可用键盘选择同一房屋/院子坐标。

## 固定来源

- [dsh-world-room 0.1.0](https://registry.npmjs.org/dsh-world-room/0.1.0) 的 gitHead：`10ebf255394738bef485a566316c5a200e0de329`。
- [精确源目录](https://github.com/chenkezhen480/dsh-world/tree/10ebf255394738bef485a566316c5a200e0de329/packages/dsh-world-room)：`src/upstream/` 中的 `kit,land,outdoor,places,props,room,routine,stage,state,world` 等八个文件逐字节保留。World Room 版权与 MIT 许可在 `LICENSE-WORLD-ROOM.txt`。
- [精确包内 Three](https://github.com/chenkezhen480/dsh-world/tree/10ebf255394738bef485a566316c5a200e0de329/packages/dsh-world-room/vendor/three)：使用同提交内的 `three.core.js`、`three.module.js`、`OrbitControls.js` 与 `BufferGeometryUtils.js`；保留 `LICENSE-THREE.txt`。没有单独复制整个依赖，生产 bundle 的字节数和指纹以 [校验清单](bundle-integrity.json) 为准。
- 未复制上游角色媒体、视频、音频或定时角色活动。当前千星 Q 版以本机批准的形象参考绘制，使用同源透明 PNG；她按原版 15 个地点的路线走到新保存的地点，行进使用四格同一套 PNG 步态；站定时脚点保持不动，只有轻微呼吸。书桌、床、扶手椅等地点不额外推断读书、睡眠或其他活动。菜圃、天气和屋外地形沿用 World Room 的绘制规则。

## 运行与释放

资产页和桌面小屋共用此渲染入口。资产页打开当前选择的小屋，私有只读 POST /plugins/qx-life/room-snapshot 接受可选 worldId，未指定时由同一资产库选择默认小屋。房间种子、站位、天气与生长均来自小屋存档，生活调度器只保留约定状态。渲染轮询不读取旧日记、活动正文或计划。

断线只显示未同步并隐藏未核实的角色和作物。无外部请求和持久的绘制循环；页面后台不轮询，退出小屋时释放渲染器。WebGL2 不可用时显示本机提示，资产页的菜圃操作和已保存的记录不受影响。

## 复验

```text
node --test room-v07/room.test.mjs
node room-v07/rebuild.mjs <已获取固定提交的上游绝对路径> <esbuild-0.25.10可执行文件绝对路径> --check
python room-v07/render-test.py --chromium <本机 Chromium 绝对路径> --screenshots <证据目录>
```

`rebuild.mjs --check` 校验两份许可证和十份源文件与 Git 对象逐字节相同，再验证可重构的 bundle；不在正常启动时联网或重编译。渲染测试需要 Python Playwright/Pillow 和本机 Chromium。它用同源认证 iframe 和合成 JSON 分别验证实际 WebGL2 房屋像素、到期标签、滚轮缩放和还原、日夜帧差异、移除 iframe 后停止刷新，以及无外部请求与页面错误。它不是 Windows WebView2 或生产账号验收。

## 小屋互动与活动

地点取景不会改存档。只有在「生活资产 → 小屋与菜圃」点「前往并保存」，才从原小屋入口保存新站位；先前小屋失效或版本冲突时，仍按本机记录拒绝或提示。三维小屋可用时只显示这一套地点选择；没有 WebGL2 时，同一个保存入口从小屋天气卡片操作。

自由走动用原版室内路线和千星四格步态。启动后会检测三维、存档与贴图并遵循系统的减少动态效果；安静、在院外或未打开这个小屋时不自动走动。默认跟随存档；勾选只改本窗口的画面活动，切标签再打开小屋可沿用，重启程序按默认设置，不写日记、站位或行为事实。

## 千星转面和动作预览

`cottage-poses.png` 是第三张同源透明贴图，以相册定妆为准绘制了侧前、背面、侧后、读书、坐姿和小憩。转面按六个确实不同的视图循环，左右对称的角度镜像，脚点仍使用贴图测出的下缘锚点。四帧行走用既有步态。动作预览在原场景取对应座位并显示微动，不改真实站位、作物、活动或日记，不等于完整的 3D 人物和逐格生活动画。

Windows 的 `verify-v13/cottage-edge.mjs` 通过原生页面加载合成存档，对比每次转面的实际画面像素，再验证读书、坐下、小憩、退出预览和重载不改存档。
