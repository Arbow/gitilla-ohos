ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
mkdir -p .work
export TMPDIR="$ROOT/.work" TMP="$ROOT/.work" TEMP="$ROOT/.work"
export CLT="$HOME/.oheco/packages/command-line-tools/26.0.0.201"
export XDG_CONFIG_HOME="$HOME/.config" DEVECO_SDK_HOME="$CLT/sdk" COMMAND_LINE_TOOL_PATH="$CLT" NODE_HOME="$CLT/node/bin"
export PATH="$NODE_HOME:$PATH" HVIGOR_USER_HOME="$HOME/.hvigor"
export CLI="$HOME/.harmonybrew/lib/node_modules/@deveco/deveco-cli/cli.js"
export BUNDLE=org.local.gitilla.port
export APP="$ROOT/harmony/entry/src/main/resources/rawfile"
export OUT="$ROOT/harmony/entry/build/default/outputs/default"
