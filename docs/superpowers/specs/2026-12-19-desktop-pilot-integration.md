# DSH Desktop Pilot 原生验证插件

仅对随附 DSH Fixture 的固定测试开关演示：提案 → 本机观察/标注 → 用户单步确认 → AXPress → 界面读回。借鉴公开的浮窗交互，不连接 Skydive 操作器、私有协议或账户。

- 以当前已通过的 DSH rc.2 为基线，插件路径 `apps/dsh-desktop-pilot`，package `@johnason/dsh-desktop-pilot`；默认不安装、不启用，显式启动选项加入独立 profile。
- 模型仅能提交固定 `toggle_fixture` 提案及查询结构化回执，不能指定应用、坐标、任意按键或直接确认。网页和应用文本不能构成本机授权。
- AppKit NSPanel 使用纯色背景；批注层不接受鼠标事件。仅具名、身份匹配的 Fixture AX 控件可执行；无法定位时只提示，不按坐标兜底。
- 本机预览使用系统 SCContentSharingPicker；仅选中的 Fixture 窗口可捕获，图像仅留本机内存。观察/看屏权限与操作权限分别取得。完整预览最低 macOS 15.2。
- 每次观察最多授予 60 秒内一次确认；提案 120 秒过期。切窗、目标/旧值变化、拒绝或停止使票据失效。停止后须明确开始新任务才可再次派发，已发出动作不承诺撤销。
- 执行前写未核实回执，执行后重新读回；不确定、进程退出或取消均不自动重试。回执必须区分 verified、unverified、stopped、rejected。
- 同用户私有 mailbox 仅传固定提案与布尔结果，既不是屏幕传输接口，也不是抵御同 UID 任意恶意程序的隔离沙箱。拒绝符号链接、错误权限/属主、未知字段、超限及畸形文件。
- 旧源码、旧 ZIP、日常 DSH profile、Vault、会话和当前服务保持原位；所有新构筑及测试输出使用唯一目录并保留。

本轮不包含语音、跨应用连续操作、通用键鼠注入或真实业务应用接管。真实 AX 点击的验收必须与纯状态机、构筑和宿主工具测试分开报告；系统授权由用户在 macOS 页面完成。

参考：[OpenAI 产品介绍](https://openai.com/index/meet-skydive/)、[停止与权限说明](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)、[Apple 系统共享选择器](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker)、[NSPanel](https://developer.apple.com/documentation/appkit/nswindow/stylemask-swift.struct/nonactivatingpanel)。
