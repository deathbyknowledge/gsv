import { createContext, type ComponentChildren } from "preact";
import { useContext } from "preact/hooks";
import { useColorTheme } from "../../components/ui/useColorTheme";
import { AuthBackground, type AuthBgVariant } from "./backgrounds/AuthBackground";
import { InstrumentBackdrop } from "../instrument/shared/InstrumentBackdrop";
import { useInstrumentViewport } from "../instrument/shared/useInstrumentViewport";
import { Wordmark } from "../instrument/shared/Wordmark";
import { PlatformIdentity } from "../../services/platform/PlatformIdentity";
import { AuthShip } from "./backgrounds/AuthShip";
import { ServiceNotice } from "../instrument/shared/ServiceNotice";
import { useT } from "../../i18n/locale";
import "../../../styles/gsv-fonts.css";
import "../instrument/instrument.css";
import "./session-theme.css";
import "./AuthLayout.css";

const SharedAuthScene = createContext(false);

/** Keep one animation alive while local sign-in, recovery, and setup panels change. */
export function AuthScene({ children, setup = false, layout = "ship", homeHref, headerActions }: {
  children: ComponentChildren;
  setup?: boolean;
  layout?: "ship" | "welcome";
  homeHref?: string;
  headerActions?: ComponentChildren;
}) {
  const t = useT();
  const { theme, toggleTheme } = useColorTheme();
  const viewportRef = useInstrumentViewport();
  return (
    <div ref={viewportRef} class={`instrument gsv-auth-surface gsv-auth-scene${layout === "welcome" ? " gsv-auth-scene-welcome" : ""}${theme === "light" ? " is-light" : ""}${setup ? " gsv-auth-surface-setup" : " gsv-auth-surface-login"}`}>
      <InstrumentBackdrop />
      <div class="instrument-viewport">
        <ServiceNotice />
        <div class="instrument-content">
        <header class="instrument-top gsv-auth-header">
          <div class="gsv-auth-identity">{homeHref ? <a href={homeHref} class="gsv-auth-home"><Wordmark /></a> : <Wordmark />}<PlatformIdentity /></div>
          <div class="gsv-auth-header-actions">
            {headerActions}
            <button type="button" onClick={toggleTheme} aria-label={t(theme === "light" ? "session.scene.toDark" : "session.scene.toLight")}>
              {t(theme === "light" ? "settings.appearance.dark" : "settings.appearance.light")}
            </button>
          </div>
        </header>
        <div class="gsv-auth-composition">
          {layout === "ship" && <AuthShip theme={theme} />}
          <div class="gsv-auth-panels">
            <SharedAuthScene.Provider value>{children}</SharedAuthScene.Provider>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}

export interface AuthLayoutProps {
  /** Background treatment: "galaxy" = GSV-forming galaxy + glyph stars
   *  (login / register), "stars" = flickering stars only (onboarding),
   *  "none" = plain void. */
  background?: AuthBgVariant | "none";
  /** When false the surface is hidden AND the animated background is unmounted
   *  (so its rAF loop stops while another session view is showing). */
  visible?: boolean;
  /** Extra class on the surface root (e.g. to set --gsv-galaxy-reserve for a
   *  wider panel). */
  surfaceClass?: string;
  children?: ComponentChildren;
}

/** Shared auth surface: full-bleed void backdrop with the design tokens scoped
 *  (.gsv-auth-theme), the chosen background behind, and a right-aligned content
 *  slot for the panel. Used by Login and the Setup/Register wizard. */
export function AuthLayout({ background = "galaxy", visible = true, surfaceClass, children }: AuthLayoutProps) {
  const { theme } = useColorTheme();
  const sharedScene = useContext(SharedAuthScene);
  return (
    <div class={`${sharedScene ? "gsv-auth-surface gsv-auth-surface-shared" : "gsv-auth-theme gsv-auth-surface"}${theme === "light" ? " is-light" : ""}${surfaceClass ? ` ${surfaceClass}` : ""}`} hidden={!visible}>
      {visible && !sharedScene && background !== "none" ? <AuthBackground variant={background} palette={theme} /> : null}
      <div class="gsv-auth-content">{children}</div>
    </div>
  );
}
