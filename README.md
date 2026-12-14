# OpenChamber Oceanus

在 [OpenChamber](https://github.com/openchamber/openchamber) 侧栏或全屏页中，为 [Oceanus](https://github.com/trapsea/opencode-oceanus) 的 9 个 Agent 分别选择模型和思考级别（`variant`）。可以为所有项目设置默认值，也可以只覆盖当前项目，不必手动编辑 JSONC。

## 从 GitHub 安装

需要 **OpenChamber 2.10.0 或更高版本**。请先在 OpenCode 中安装 [opencode-oceanus](https://github.com/trapsea/opencode-oceanus)。本扩展是配置面板，不会代为安装或启动 Oceanus。

1. 打开 OpenChamber 的 **设置 → 扩展（Settings → Extensions）**。
2. 粘贴以下仓库地址，点击 **添加（Add）**：

   ```text
   https://github.com/trapsea/openchamber-oceanus
   ```

3. 核对并批准文件访问权限：当前项目的文件读写，以及用户目录下的 `opencode-oceanus.jsonc` 和 `opencode-oceanus.json`。扩展通过宿主 SDK 操作文件，不启动本地服务。
4. 点击右侧栏中的 **Oceanus** 打开配置面板。

仓库已包含构建产物，安装时无需运行 Bun 或 npm。以后可在扩展列表中选择 **更新（Update）**。如果已从本地目录添加同名扩展，请先保存草稿，再移除本地安装并使用上面的地址重新添加。

## 切换和编辑预设

面板打开时优先显示当前预设。**编辑对象**决定要修改哪一组配置，切换下拉选项只查看，不会自动激活。

1. 默认显示 **用户默认**；如需项目级设置，选择 **当前项目**。未配置时入口显示为 **添加当前项目配置**，首次保存项目设置时才创建文件。项目下可选用户和项目两层的预设，用户默认下只列出用户预设。
2. 从 **编辑对象** 选择已有预设，或选择 **＋ 新建预设**，输入名称并直接展开 Agent 设置模型和思考级别。新建预设及模型配置在预览确认后一起保存，不会自动启用。
3. 要同时启用它，点击 **设为当前预设**。如只想修改预设内容，跳过此步。
4. 模型修改或启用预设时，点击 **预览变更**，核对保存后的预设和模型来源，确认保存。只切换时仅更新顶层 `preset`，不会复制预设或重写独立覆盖。

项目继承用户预设时，可点击 **固定为项目预设**，以后用户切换默认预设也不会改变项目的选择。点击 **恢复用户默认** 可取消固定。用户级 **清除默认预设** 只移除选择，不删除已有预设。

选择已有预设后，点击 **删除本层预设 → 预览变更 → 确认删除并保存** 可删除当前作用域的预设定义。项目中的用户继承项需到用户默认中删除；项目级同名定义删除后，用户同名定义仍保留。本层已选中的预设若不再存在，本层选择也会清除。删除用户预设可能影响其他项目；如当前项目固定引用该预设且没有同名项目定义，须先切换项目预设。

**为什么切换后某个模型没变？** 独立覆盖比预设优先。预设编辑界面显示的是预设本身；在 **独立覆盖 · agents** 中可查看合并结果及来源。若项目与用户存在同名预设，在项目中编辑只写入项目文件，其他字段继续继承。

## 单独覆盖一个 Agent

以只修改当前项目的 `oracle` 为例：

1. 选择 **当前项目 → 独立覆盖 · agents**，确认面板显示的目标路径。
2. 展开 `oracle`，点击 **选择** 打开 OpenChamber 模型列表，或手动填写 `provider/model`。
3. 选择该模型支持的思考级别，或输入自定义变体。留空表示继承，不等于显式填写 `default`。
4. 点击 **预览变更**，核对模型、变体及来源，确认保存。重新加载 Oceanus / OpenCode 后验证，扩展不会主动切换正在运行的会话。

如需撤销本层覆盖，点击 **恢复继承**，再次预览并保存。要设置跨项目的默认模型，请改选 **用户默认**。

## 配置规则

- 项目：`.opencode/opencode-oceanus.jsonc`；用户：`~/.config/opencode/opencode-oceanus.jsonc`。同目录优先 `.jsonc`，其次 `.json`，没有文件时保存才新建 `.jsonc`。只支持默认用户路径，不能探测远程进程或 `OPENCODE_CONFIG_DIR`、`XDG_CONFIG_HOME` 指向的其他目录。
- 配置语义参考 Oceanus 1.1.0。按字段推算模型和变体，优先级从高到低为项目 `agents`、用户 `agents`、项目当前预设、用户当前预设。顶层 `variant` 优先于模型中的 `#variant`。数组按 Oceanus 注册逻辑展示首项，已有数组不在面板中改写。模型设置只写入 `agents.<agent>` 或 `presets.<预设名>.<agent>` 的 `model`、`variant`。
- 面板显示的是磁盘配置推算值，不检测运行时插件安装状态、不校验所有 Oceanus 字段。宿主模型选择器不返回可用变体列表，建议值未验证。`observer` 需选支持图像输入的模型。
- 使用 JSONC 局部编辑，尽量保留格式和注释。保存前重读两层配置检测冲突，写入调用 SDK 原子替换；检查与写入不是单个事务，原文件权限由宿主决定。草稿只在当前面板实例中保留，关闭或重载前请保存。

## 开发

安装 [Bun](https://bun.sh/) 和 Chrome 后执行：

```bash
git clone https://github.com/trapsea/openchamber-oceanus.git
cd openchamber-oceanus
bun install --frozen-lockfile
bun run verify
```

验证包括构建、面板类型检查、SDK 包检查、配置测试和模拟宿主的 Chrome 交互测试（可通过 `CHROME_PATH` 指定浏览器）。测试不修改真实配置。开发时也可以在 **设置 → 扩展** 添加仓库根目录的绝对路径。

源文件在 `panel/`，`panel/main.js` 是安装所需的浏览器构建产物，修改后使用 `bun run build` 更新。发布或复制扩展时需包含该文件。
