import { useEffect, useState } from "react";
import {
  Check,
  Download,
  FolderOpen,
  HardDrive,
  RefreshCw,
  X,
} from "lucide-react";
import "./environment.css";

type Props = {
  call: (action: string, data?: any) => Promise<any>;
  onClose: () => void;
};
type EnvironmentState = {
  bin: string;
  version: string;
  available: boolean;
  automatic: boolean;
  managed: string[];
  tools: { name: string; installed: boolean }[];
  activity: { running: boolean; message: string; log: string };
};

export default function Environment({ call }: Props) {
  const [state, setState] = useState<EnvironmentState>();
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  async function invoke(action: string, path?: string) {
    if (action !== "status") {
      setPending(true);
      setConfirm(false);
    }
    try {
      setError("");
      const result = await call("env:" + action, { path });
      if (result) setState(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (action !== "status") setPending(false);
    }
  }
  async function directory(action: string) {
    try {
      const path = await call("pick", { kind: "folder" });
      if (path) await invoke(action, path);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void invoke("status");
  }, []);
  useEffect(() => {
    if (!state?.activity.running) return;
    const timer = setInterval(() => {
      void invoke("status");
    }, 1200);
    return () => clearInterval(timer);
  }, [state?.activity.running]);
  if (!state && !error) return <p role="status">正在检测 TeX Live…</p>;
  return (
    <div className="rm-env" aria-busy={pending}>
      {state && (
        <>
          <section>
            <div className="rm-env-heading">
              <h3>{state.bin ? state.version : "未配置 TeX Live"}</h3>
              {state.bin &&
                (state.available ? (
                  <span>{state.automatic ? "系统路径" : "指定路径"}</span>
                ) : (
                  <span className="missing">找不到 latexmk，请重新选择</span>
                ))}
            </div>
            <p className={state.bin ? "rm-env-path" : undefined}>
              {state.bin || "请选择已有环境，或在下方安装独立环境。"}
            </p>
            {state.bin && (
              <div className="rm-env-tools" role="group" aria-label="工具检测">
                {state.tools.map((t) => (
                  <span
                    key={t.name}
                    className={t.installed ? "" : "missing"}
                    title={t.installed ? "已安装" : "未安装"}
                  >
                    {t.installed ? (
                      <Check size={14} aria-label="已安装" />
                    ) : (
                      <X size={14} aria-label="未安装" />
                    )}{" "}
                    {t.name}
                  </span>
                ))}
              </div>
            )}
            <div className="rm-env-actions">
              <button
                disabled={pending || state.activity.running}
                onClick={() => directory("use")}
              >
                <FolderOpen size={16} /> 选择已有环境
              </button>
              <button
                disabled={pending || state.activity.running}
                onClick={() => invoke("auto")}
              >
                <RefreshCw size={16} /> 自动检测
              </button>
            </div>
          </section>
          <section>
            <h3>独立安装与更新</h3>
            <p>
              完整 TeX Live 将安装在本机应用数据目录，请预留至少 15 GB
              空间。安装完成后自动切换，已有版本会保留。离线安装请选择官方 ISO
              挂载目录或完整镜像目录。
            </p>
            {state.managed.map((dir) => (
              <div className="rm-env-managed" key={dir}>
                <span className="rm-env-path">{dir}</span>
                <button
                  disabled={
                    pending ||
                    state.activity.running ||
                    state.bin.startsWith(dir)
                  }
                  onClick={() => invoke("use", dir)}
                >
                  {state.bin.startsWith(dir) ? "当前使用" : "切换"}
                </button>
              </div>
            ))}
            {state.activity.running ? (
              <div className="rm-env-actions">
                <button
                  className="danger"
                  disabled={pending}
                  onClick={() => invoke("cancel")}
                >
                  停止安装
                </button>
              </div>
            ) : confirm ? (
              <div className="rm-env-actions">
                <button
                  className="rm-env-go primary"
                  disabled={pending}
                  onClick={() => invoke("online")}
                >
                  确认下载并安装
                </button>
                <button onClick={() => setConfirm(false)}>取消</button>
              </div>
            ) : (
              <div className="rm-env-actions">
                <button
                  className="rm-env-go primary"
                  disabled={pending}
                  onClick={() => setConfirm(true)}
                >
                  <Download size={16} />
                  {state.managed.length ? "安装最新版本" : "在线安装"}
                </button>
                <button disabled={pending} onClick={() => directory("offline")}>
                  <HardDrive size={16} />
                  从离线源安装
                </button>
              </div>
            )}
            {state.activity.message && (
              <p role="status">{state.activity.message}</p>
            )}
            {state.activity.log && <pre>{state.activity.log.slice(-850)}</pre>}
          </section>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
