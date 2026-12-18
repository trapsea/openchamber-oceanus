# OpenChamber Oceanus

在 [OpenChamber](https://github.com/openchamber/openchamber) 侧栏或全屏页中，为 [Oceanus](https://github.com/trapsea/opencode-oceanus) 的 9 个 Agent 配置模型、实时思考级别（`variant`）和运行时提示词。可以为所有项目设置默认值，也可以只覆盖当前项目，不必手动编辑 JSONC。

## 从 GitHub 安装

需要 **OpenChamber 2.10.0 或更高版本**。请先在 OpenCode 中安装 [opencode-oceanus](https://github.com/trapsea/opencode-oceanus)。本扩展是配置面板，不会代为安装或启动 Oceanus。

1. 打开 OpenChamber 的 **设置 → 扩展（Settings → Extensions）**。
2. 粘贴以下仓库地址，点击 **添加（Add）**：

   ```text
   https://github.com/trapsea/openchamber-oceanus
   ```

3. 核对并批准文件访问权限（当前项目的文件读写，以及用户目录下的 `opencode-oceanus.jsonc` 和 `opencode-oceanus.json`）和本地扩展服务。本地服务只执行 `opencode api model.list` 与 `opencode api agent.list`，分别读取当前模型可用的思考级别和 Oceanus Agent 的当前运行时提示词。
4. 点击右侧栏中的 **Oceanus** 打开配置面板。

实时读取要求运行 OpenChamber 的机器上能执行 `opencode` 命令，并且该命令能连接到当前 OpenCode 服务。扩展服务只提供鉴权的只读查询接口（仅返回模型变体和 9 个 Oceanus Agent 的 `system` 文本），不会读取或返回模型密钥，也不会写入 OpenCode 配置。若服务未授权、`opencode` 不可用或模型不在当前列表中，面板会显示错误并保留手动继承/当前值，不会退回固定思考级别列表。

扩展服务会依次查找 `OPENCODE_BINARY`/`OPENCODE_PATH` 等显式环境变量、`PATH`，以及常见安装目录。Windows 下会识别 `.exe`、`.cmd`、`.bat` 并按 `PATHEXT` 搜索，支持 `%USERPROFILE%\.opencode\bin\opencode.exe`、npm/Scoop/Chocolatey/Bun、WinGet 等标准位置；`.cmd` 会通过 `ComSpec` 调用。若 OpenCode CLI 安装在非标准目录且未加入 `PATH`，请将其目录加入运行 OpenChamber 的环境变量。

仓库已包含构建产物，安装时无需运行 Bun 或 npm。以后可在扩展列表中选择 **更新（Update）**。如果已从本地目录添加同名扩展，请先保存草稿，再移除本地安装并使用上面的地址重新添加。

## 切换和编辑预设

面板打开时优先显示当前预设。**编辑对象**决定要修改哪一组配置，切换下拉选项只查看，不会自动激活。

1. 默认显示 **用户默认**；如需项目级设置，选择 **当前项目**。未配置时入口显示为 **添加当前项目配置**，首次保存项目设置时才创建文件。项目下可选用户和项目两层的预设，用户默认下只列出用户预设。
2. 从 **编辑对象** 选择已有预设，或选择 **＋ 新建预设**，输入名称后直接展开 Agent 卡片，在“模型与思考级别”或“提示词”标签中配置。所有编辑都在当前页面内联完成，无需跳转。新建预设及变更在预览确认后一起保存，不会自动启用。
3. 要同时启用它，点击 **设为当前预设**。如只想修改预设内容，跳过此步。
4. 模型或提示词修改、启用预设时，点击 **预览变更**，核对保存后的预设、模型来源和提示词差异，确认保存。只切换时仅更新顶层 `preset`，不会复制预设或重写独立覆盖。

项目继承用户预设时，可点击 **固定为项目预设**，以后用户切换默认预设也不会改变项目的选择。点击 **恢复用户默认** 可取消固定。用户级 **清除默认预设** 只移除选择，不删除已有预设。

选择已有预设后，点击 **删除本层预设 → 预览变更 → 确认删除并保存** 可删除当前作用域的预设定义。项目中的用户继承项需到用户默认中删除；项目级同名定义删除后，用户同名定义仍保留。本层已选中的预设若不再存在，本层选择也会清除。删除用户预设可能影响其他项目；如当前项目固定引用该预设且没有同名项目定义，须先切换项目预设。

**为什么切换后某个模型没变？** 独立覆盖比预设优先。预设编辑界面显示的是预设本身；在 **独立覆盖 · agents** 中可查看合并结果及来源。若项目与用户存在同名预设，在项目中编辑只写入项目文件，其他字段继续继承。

## 单独覆盖一个 Agent

以只修改当前项目的 `oracle` 为例：

1. 选择 **当前项目 → 独立覆盖 · agents**，确认面板显示的目标路径。
2. 展开 `oracle`，点击 **选择** 打开 OpenChamber 模型列表，或手动填写 `provider/model`。
3. 展开后会自动从 OpenCode 实时加载该模型可用的思考级别；切换模型或填写模型后会重新加载。下拉框只展示当前模型实际提供的变体，已有配置若不在新模型列表中会单独标记并提示。可点击 **刷新** 重新读取。留空表示继承，不等于显式填写 `default`。
4. 点击 **预览变更**，核对模型、变体及来源，确认保存。重新加载 Oceanus / OpenCode 后验证，扩展不会主动切换正在运行的会话。

如需撤销本层覆盖，点击 **恢复模型继承**，再次预览并保存。要设置跨项目的默认模型，请改选 **用户默认**。

## 编辑提示词

展开 Agent 并切换到 **提示词** 标签：

- **当前运行时提示词**：读取自当前 OpenCode 已注册的 Agent 信息，包含 Oceanus 默认提示词、当前覆盖以及注册时拼接的追加内容。可点击“复制运行时”复制完整文本，或在“当前运行时完整提示词”中查看。
- **系统提示词覆盖**：输入或修改本层的 `prompt`。未设置本层覆盖时会以当前运行时提示词为起点显示；直接编辑并保存会写入 `prompt`，这会**完整替换**默认系统提示词，而不是在其后追加。默认提示词中的协作约束、只读规则和 `CHILD_BLOCKING_RULE` 等需要用户自行保留或重新加入。
- **附加编排提示词（`orchestratorPrompt`）**：可折叠的高级项，保存后由 Oceanus 在注册时追加到系统提示词末尾；如果已有该字段，编辑完整提示词时应避免重复追加。
- **恢复默认提示词**：移除本层的 `prompt` 和 `orchestratorPrompt` 覆盖；如果未保存过覆盖，会直接清空草稿并回到当前继承内容。保存并重新加载 Oceanus / OpenCode 后恢复默认提示词。若其他作用域或预设仍有提示词覆盖，预览会提示仍继承的来源，需要到对应位置恢复默认；已经保存的覆盖在重新加载前仍可能反映在运行时提示词中。
- 实时提示词只表示当前项目已注册的 Agent 状态，不包含尚未保存的草稿；编辑未启用的预设或其他作用域时它仅供参考，不代表所选预设重新加载后的结果，也不代表其他插件或单次请求额外注入的全部内容。保存提示词后请重新加载 Oceanus / OpenCode 再验证，项目级提示词修改不假定自动热更新。

## 配置规则

- 项目：`.opencode/opencode-oceanus.jsonc`；用户：`~/.config/opencode/opencode-oceanus.jsonc`。同目录优先 `.jsonc`，其次 `.json`，没有文件时保存才新建 `.jsonc`。只支持默认用户路径，不能探测远程进程或 `OPENCODE_CONFIG_DIR`、`XDG_CONFIG_HOME` 指向的其他目录。
- 配置语义参考 Oceanus 1.1.0。按字段推算模型和变体，优先级从高到低为项目 `agents`、用户 `agents`、项目当前预设、用户当前预设。顶层 `variant` 优先于模型中的 `#variant`。数组按 Oceanus 注册逻辑展示首项，已有数组不在面板中改写。模型和提示词设置写入 `agents.<agent>` 或 `presets.<预设名>.<agent>` 的 `model`、`variant`、`prompt`、`orchestratorPrompt`。
- 面板显示的是磁盘配置推算值，不检测运行时插件安装状态、不校验所有 Oceanus 字段。思考级别来自当前 OpenCode 的实时模型目录，提示词来自当前已注册 Agent；两种查询各有 3 秒服务端缓存。模型选择器本身只返回模型 ID。`observer` 需选支持图像输入的模型。
- 使用 JSONC 局部编辑，尽量保留格式和注释。保存前重读两层配置检测冲突，写入调用 SDK 原子替换；检查与写入不是单个事务，原文件权限由宿主决定。草稿只在当前面板实例中保留，关闭或重载前请保存。

## 开发

安装 [Bun](https://bun.sh/) 和 Chrome 后执行：

```bash
git clone https://github.com/trapsea/openchamber-oceanus.git
cd openchamber-oceanus
bun install --frozen-lockfile
bun run verify
```

验证包括构建、面板类型检查、SDK 包检查、配置/目录解析测试、模拟宿主的本地服务 HTTP 测试和 Chrome 交互测试（可通过 `CHROME_PATH` 指定浏览器）。测试不修改真实配置。开发时也可以在 **设置 → 扩展** 添加仓库根目录的绝对路径。

源文件在 `panel/`、`service/`；`panel/main.js` 和 `service/main.js` 是安装所需的构建产物，修改后使用 `bun run build` 更新。发布或复制扩展时需包含这两个文件。
