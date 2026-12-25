# Snowfall & Snowman Physics Engine (Standalone Demo)

将 `claude.ai` 网页端冬日彩蛋（内部代号 `cai_meandering_orbit`）完整反解、去压缩重命名并拆分为**零第三方依赖、纯原生 ES Modules** 的独立可运行物理引擎与交互式 Playground。

> **免责声明 / Note**：本项目用于前端图形学、程序化噪点点彩着色（Procedural Stipple Shading）与 2D 交互物理引擎架构研究学习。原版视觉与物理参数设计归属 Anthropic。

---

## ✨ 核心特性与物理机制

1. **WebGL2 实例化飘雪渲染 + 鼠标风场涡旋 (`src/render-webgl2.js`)**
   - 预烘焙 `12 种有机雪花轮廓 × 48 旋转角度` 的精灵图集（`OffscreenCanvas`），通过 `#version 300 es` 的 `drawArraysInstanced` 单次 Draw Call 渲染多达 `4,000` 片多景深雪花（不支持 WebGL2 时自动无感回退至 Canvas 2D）。
   - 鼠标移动时在屏幕空间实时注入高斯旋度风场涡旋（Gaussian Curl & Drag Vortices），让飘雪随指针轨迹自然盘旋。

2. **插画级点彩噪点光影 (`src/theme.js`, `src/render-2d.js`)**
   - 使用协程生成器（`function* createThemeAssetBaker`）跨帧渐进烘焙 `256×256` 周期平滑噪点阈值图与 `128×128` RGBA32 点彩查找表（Stipple LUT），零掉帧。
   - **双主题调色盘**：暗夜模式（`dark`）为柔和暖白积雪；晴雪模式（`light`）拥有冰蓝高对比点彩阴影与双倍风雪密度。
   - 雪堆轮廓支持 Chaikin 曲线细分与卡片上沿悬垂雪檐（Overhanging Snow Cornice），通过前后双 Canvas（`z-index: 1` 背景层 + `z-index: 3` 前景雪檐层）夹住输入框卡片（`z-index: 2`），呈现积雪自然垂挂在圆角边框上的立体遮挡感。

3. **一维高度场积雪、挖沟坍塌与抛洒雪粒 (`src/snow-drift.js`)**
   - `ComposerDrift`：贴合卡片圆角上沿的可压实（`pack`）、可推铲（`plow`）基础薄雪层。
   - `SnowPile`：33 阶渐进生长的深厚雪堆（卡片顶三峰雪包 + 页面底六峰风蚀沙丘），支持鼠标划过挖沟、重力坍塌雪崩（`caveIn` -> 抛洒至多 `7,000` 颗带空气阻力的飞溅雪粒）以及抛物线下包络凸包平滑（`convexHullSmooth`）。

4. **搓雪球与三层围巾雪人物理 (`src/snowman-physics.js`)**
   - **推雪成球**：沿卡片上沿横扫积雪时，前端雪堆越推越高（`SnowPlowBank`），攒够质量或减速时自动卷曲成滚动雪球（`curl` / `gather`）。
   - **滚大与碰撞**：按住或推动雪球在雪堆上滚动会自动吃雪变大；高速（`> 470 px/s`）砸向卡片或其它雪球会炸裂成漫天雪屑（`burst`）；大雪球撞上小雪球（质量 `> 3x`）会将其吞并融合。
   - **堆雪人与彩蛋细节**：
     - 底部雪球半径 `>= 10.5px` 时，叠上第 2 颗雪球即可诞生**雪人**（弹簧动画弹出木炭眼睛、3D 透视缩短的胡萝卜鼻子，右侧树枝小手还会挥手打招呼！）。
     - **眼神追踪**：雪人的眼睛与胡萝卜鼻子会实时平滑转向你的鼠标指针（2D Gaze Tracking）。
     - **珊瑚橙围巾**：叠满 **3 层雪球**自动解锁 Claude 标志性 `#d97757` 珊瑚橙双层围巾！（叠第 4 层或头重脚轻则会喜剧性地坍塌 `SnowmanPlop`，五官和围巾四散飞出~）
     - **整只搬运与拉扯**：抓住雪人最底下的雪球可以整只拎走（上方雪球带有弹簧单摆倾斜惯性）；拉扯种在雪地里的雪人身体则会触发弹性抗拒直至推倒。

---

## 🚀 快速运行（本地 & GitHub Pages）

项目为**纯静态原生浏览器 ES Modules**（无后端依赖、无需打包构建、全相对路径，已内置 `.nojekyll`）：

- **GitHub Pages 直接部署**：在仓库 `Settings → Pages → Build and deployment` 中选择 `Deploy from a branch`，分支选 `main` / `/(root)` 保存即可直接在线运行（默认地址：`https://l2oi.github.io/claude-snow/`）。
- **本地零依赖启动**：

```bash
git clone https://github.com/L2OI/claude-snow.git
cd claude-snow
node server.mjs
```

随后在浏览器打开 `http://127.0.0.1:4173` 即可体验完整 Playground。

---

## 📂 模块化目录结构

```text
claude-snow/
├── index.html              # 交互式 Playground（含主题切换、暴雪堆积、召唤围巾雪人、换行抖雪）
├── styles.css              # 暗夜 / 晴雪双主题样式与双层 Canvas 舞台布局
├── server.mjs              # 零依赖 Node.js 本地静态服务器
├── package.json            # 项目元信息
└── src/
    ├── index.js            # 引擎主入口 `mountSnowScene(options)` 与生命周期/控制 API
    ├── math.js             # 2D 确定性哈希、周期平滑噪点、LogSumExp 软最大值、凸包平滑
    ├── theme.js            # 暗夜/晴雪调色盘与跨帧渐进式雪花图集 & 点彩 LUT 烘焙器
    ├── particles.js        # 飞溅雪粒、有机雪花多边形、峰顶风吹雪雾 (Wisps)、边角抖落雪块 (Clumps)
    ├── dom-obstacles.js    # DOM 障碍物避让测量与输入框弹跳弹簧 (BoxBounceSpring)
    ├── snow-drift.js       # 卡片基础薄雪层 (ComposerDrift)、多阶积雪堆 (SnowPile) 与挖沟雪崩物理
    ├── snowman-physics.js  # 推雪铲 (SnowPlowBank)、雪球滚动/吞并/堆叠、三层围巾雪人、眼神追踪与坍塌
    ├── render-2d.js        # 雪球球体+接触环境光遮蔽 (AO) 点彩缓存、雪人五官围巾挥手渲染、悬垂雪檐绘制
    └── render-webgl2.js    # `#version 300 es` WebGL2 实例化飘雪渲染器（带 Canvas 2D 自动回退）
```

---

## 🧩 嵌入到任意网页的最小示例

只需一个 `position: relative` 的舞台容器，内部包含一个标题元素（`[data-snow-greeting]` 或 `<h1>`）和一个卡片元素（`[data-snow-card]`，`z-index: 2`）：

```js
import { mountSnowScene } from './src/index.js';

const scene = mountSnowScene({
  mainEl: document.querySelector('#my-stage'),
  getTheme: () => 'dark',       // 'dark' | 'light'
  initialCardSnow: 0.5,         // 初始卡片积雪比例 (0..1)
  initialGroundSnow: 0.4,       // 初始页面底部沙丘积雪比例 (0..1)
  intensityOverride: null,      // null = 随空闲时间自然增强；也可传 0..1 固定风雪强度
  onSnowmanBuilt: ({ totalBuilt }) => {
    console.log(`堆出了第 ${totalBuilt} 只雪人！`);
  },
});

// 常用动态控制 API：
// scene.addSnow(0.4);          // 立即增加积雪
// scene.spawnSnowman(3);       // 直接生成一只 3 层围巾雪人
// scene.shakeCard();           // 弹跳抖落卡片边缘雪块
// scene.setIntensity(0.85);    // 切换大风雪
// scene.refreshTheme();        // 主题切换后刷新点彩配色
// scene.clearSnow();           // 清空积雪与雪人
// scene.destroy();             // 卸载所有事件与 WebGL2 上下文
```
