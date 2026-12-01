import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { useT } from "../../../i18n/locale";
import { publicDeployment, serviceNoticeText } from "../../../services/deployment";
import "./service-notice.css";

/** An operator's temporary notice leaves all chat and navigation controls available. */
export function ServiceNotice() {
  const t = useT();
  const notice = publicDeployment().serviceNotice;
  const [dismissed, setDismissed] = useState(() => {
    try { return window.sessionStorage?.getItem("gsv.service-notice.dismissed"); } catch { return null; }
  });
  const message = notice && notice.id !== dismissed ? serviceNoticeText() : undefined;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const viewport = element?.parentElement;
    if (!element || !viewport) return;
    const measure = () => viewport.style.setProperty("--instrument-service-notice-height", `${element.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => { observer.disconnect(); viewport.style.removeProperty("--instrument-service-notice-height"); };
  }, [message]);
  const dismiss = () => {
    if (!notice) return;
    try { window.sessionStorage?.setItem("gsv.service-notice.dismissed", notice.id); } catch { /* Dismissal still works for this view without storage. */ }
    setDismissed(notice.id);
  };
  return message ? <div ref={ref} class="instrument-service-notice" role="status">
    <span>{message}</span>
    <button type="button" class="instrument-service-notice-dismiss" aria-label={t("ui.alert.dismiss")} onClick={dismiss}>×</button>
  </div> : null;
}
