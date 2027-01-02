.PHONY: dev install test build clean load-extension \
       build-tray build-host tray tray-status tray-rebuild menu-bar \
       install-macos install-macos-daemon install-macos-menubar \
       uninstall-macos daemon-status \
       install-linux uninstall-linux \
       install-windows uninstall-windows \
       package package-macos package-macos-compact package-macos-x64 package-windows package-windows-arm64 package-linux package-linux-deb package-linux-deb-arm64 package-linux-rpm package-linux-rpm-arm64 package-chrome-extension

# 一键启动开发环境（两个进程并行）
dev: install
	@echo "Starting companion + extension dev servers..."
	@cd companion && npm run dev & \
	cd chrome-extension && npm run dev & \
	wait

# ── 依赖管理 ──

COMPANION_STAMP := companion/node_modules/.install-stamp
EXTENSION_STAMP := chrome-extension/node_modules/.install-stamp

$(COMPANION_STAMP): companion/package-lock.json
	@echo "Installing companion dependencies..."
	@cd companion && npm ci
	@touch $@

$(EXTENSION_STAMP): chrome-extension/package-lock.json
	@echo "Installing chrome-extension dependencies..."
	@cd chrome-extension && npm ci
	@touch $@

# 安装所有依赖
install: $(COMPANION_STAMP) $(EXTENSION_STAMP)

# 运行全部测试
test: install
	npm --prefix companion test
	npm --prefix chrome-extension test

# 构建所有
build: install
	cd companion && npm run build
	cd chrome-extension && npm run build

# 打开 Chrome 扩展管理页面（手动加载）
load-extension:
	@echo "1. Open chrome://extensions"
	@echo "2. Enable Developer Mode"
	@echo '3. Click "Load unpacked" → chrome-extension/build/chrome-mv3-prod/'
	@open "chrome://extensions" 2>/dev/null || echo "Please open chrome://extensions manually"

# 清理构建产物
clean:
	rm -rf companion/dist companion/.test-dist
	rm -rf chrome-extension/build chrome-extension/.test-dist

# ── Swift 托盘 / Host ──

# 编译 Swift 托盘（macOS Apple Silicon）
build-tray:
	@echo "Building Swift tray for macOS ARM64..."
	@cd companion && ./src/tray/build-tray.sh

# 编译 cmspark-host + precompile host-scripts/*.scpt（macOS host-use）
build-host:
	@echo "Building cmspark-host + host-scripts..."
	@cd companion && npm run build:host

# ── 系统托盘 ──

# 启动系统托盘（跨平台，推荐方式）
tray:
	@cd companion && npm run tray

# 查看托盘后端信息
tray-status:
	@cd companion && npm run tray:status

# 重新编译 Swift 托盘（macOS）
tray-rebuild:
	@cd companion && npm run tray:rebuild

# 已弃用，请使用 tray
menu-bar:
	@echo "[WARN] 'make menu-bar' 已弃用，请使用 'make tray'"
	@cd companion && npm run tray

# ── macOS ──

# macOS 一键安装（构建 + Swift 托盘 + 守护进程 + 菜单栏）
install-macos: build build-tray
	@echo "Installing CMspark macOS daemon..."
	@CMSPARK_AGENT_PATH="$(PWD)/companion/dist/index.js" ./scripts/install-daemon.sh daemon-only
	@CMSPARK_AGENT_PATH="$(PWD)/companion/dist/index.js" ./scripts/install-daemon.sh menubar-only
	@echo "CMspark macOS 安装完成"

# macOS 安装后台守护进程
install-macos-daemon: build
	@echo "Installing CMspark macOS daemon..."
	@CMSPARK_AGENT_PATH="$(PWD)/companion/dist/index.js" ./scripts/install-daemon.sh daemon-only

# macOS 安装菜单栏启动器
install-macos-menubar: build
	@echo "Installing CMspark macOS menubar..."
	@CMSPARK_AGENT_PATH="$(PWD)/companion/dist/index.js" ./scripts/install-daemon.sh menubar-only

uninstall-macos:
	@echo "Uninstalling CMspark macOS..."
	@./scripts/uninstall-daemon.sh

# 查看守护进程状态
daemon-status:
	@cd companion && npm run daemon:status

# ── Linux ──

install-linux: build
	@echo "Installing CMspark Linux daemon..."
	@CMSPARK_AGENT_PATH="$(PWD)/companion/dist/index.js" ./scripts/install-daemon.sh

uninstall-linux:
	@echo "Uninstalling CMspark Linux daemon..."
	@./scripts/uninstall-daemon.sh

# ── Windows ──

install-windows: build
	@echo "Installing CMspark Windows daemon..."
	@powershell -ExecutionPolicy Bypass -File scripts/install-daemon.ps1

uninstall-windows:
	@echo "Uninstalling CMspark Windows daemon..."
	@powershell -ExecutionPolicy Bypass -File scripts/uninstall-daemon.ps1

# ── 打包 ──

# 打包当前平台
package: build
	@bash scripts/package.sh

# 打包 macOS ARM64（含 Swift 托盘 + cmspark-host + DMG 安装包）
# build-host is required: package.sh hard-fails without cmspark-host + *.scpt.
package-macos: build build-host
	@bash scripts/package.sh macos-arm64
	@echo "Building macOS DMG installer..."
	@bash scripts/create-dmg.sh
	@echo "Done: dist-package/CMspark-v*-macOS-arm64.dmg"

# macOS 完整应用的紧凑归档。复用现有发布守卫、原生构建和应用签名。
package-macos-compact: install
	@bash scripts/package.sh --macos-compact

# 打包 Intel macOS DMG（必须在原生 Intel macOS 上构建）
package-macos-x64: build build-host
	@bash scripts/package.sh macos-x64
	@CMSPARK_MACOS_PLATFORM=macos-x64 bash scripts/create-dmg.sh
	@echo "Done: dist-package/CMspark-v*-macOS-x64.dmg"

# 打包 Windows x64 官方产物（与 CI 同源：package.sh）
# zip: dist-package/cmspark-v{ver}-windows-x64.zip
# Setup.exe: dist-package/CMspark-Setup-v{ver}.exe（需 makensis；CI 设 CMSPARK_REQUIRE_NSIS=1）
# 本地 SEA：powershell -File scripts/build-windows-exe.ps1 或 build-package.bat
package-windows: install
	@bash scripts/package.sh windows-x64
	@echo "Official zip: dist-package/cmspark-v*-windows-x64.zip"
	@echo "Setup.exe:    dist-package/CMspark-Setup-v*-windows-x64.exe (skipped with a warning if makensis is missing)"

package-windows-arm64: install
	@bash scripts/package.sh windows-arm64

# 打包 Linux x64
package-linux: build
	@bash scripts/package.sh linux-x64

# 打包 Linux x64 Debian 安装包（沿用 package-linux 的 staging）
package-linux-deb: package-linux
	@bash scripts/build-linux-deb.sh linux-x64

package-linux-deb-arm64: build
	@bash scripts/package.sh linux-arm64
	@bash scripts/build-linux-deb.sh linux-arm64

package-linux-rpm: package-linux
	@bash scripts/build-linux-rpm.sh linux-x64

package-linux-rpm-arm64: build
	@bash scripts/package.sh linux-arm64
	@bash scripts/build-linux-rpm.sh linux-arm64

package-chrome-extension: $(COMPANION_STAMP) $(EXTENSION_STAMP)
	@bash scripts/fast-gate.sh
	@cd chrome-extension && npm test
	@cd chrome-extension && npm run build
	@bash scripts/package-chrome-extension.sh
