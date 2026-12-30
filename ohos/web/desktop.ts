// The shared settings views reference desktop services. Do not expose them
// through the repository bridge or attempt Tauri IPC on HarmonyOS.
export const isTauri = () => false;
export async function invoke(): Promise<never> {
  throw Error("鸿蒙版暂不可用");
}
