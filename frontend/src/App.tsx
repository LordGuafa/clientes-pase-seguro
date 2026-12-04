import { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useState } from "react";
import {
  checkGatewayStatus,
  createApiRequest,
  resetSimulationState,
  type DemoMode,
  type GatewayConfigStatus,
} from "./api";
import { LOGO_ASSET } from "./eventMedia";
import { ROUTES, resolveRouteFromLocation, routeToHash, type RouteKey } from "./routing";
import AuditorView from "./views/AuditorView";
import BuyerView from "./views/BuyerView";
import EntryView from "./views/EntryView";
import OrganizerView from "./views/OrganizerView";

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class ViewErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || "Error inesperado en la vista." };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: "" });
    }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error state is rendered inline for the operator.
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <section className="ps-alert ps-alert--danger" role="alert">
          <h2>No fue posible renderizar esta vista</h2>
          <p>{this.state.message}</p>
        </section>
      );
    }
    return this.props.children;
  }
}

function RouteIcon({ routeKey }: { routeKey: RouteKey }) {
  if (routeKey === "comprador") {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v2a1.5 1.5 0 0 0 0 3v2A2.5 2.5 0 0 1 17.5 18h-11A2.5 2.5 0 0 1 4 15.5v-2a1.5 1.5 0 0 0 0-3v-2Z"
          stroke="currentColor"
          strokeWidth="1.9"
        />
        <path d="M9.5 6.5v11" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.2 2.2" />
      </svg>
    );
  }
  if (routeKey === "acceso") {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <rect x="8" y="8" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    );
  }
  if (routeKey === "organizador") {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3.5" y="5" width="17" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
        <path d="M8 3.5v3M16 3.5v3M3.5 9.5h17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3.5 5 6.5v5.2c0 4.5 3 8.3 7 9.8 4-1.5 7-5.3 7-9.8V6.5l-7-3Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="m9.2 12.2 2 2 3.8-4"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function App() {
  const [route, setRoute] = useState<RouteKey>(() =>
    resolveRouteFromLocation(window.location.hash, window.location.pathname),
  );
  const [hashSnapshot, setHashSnapshot] = useState<string>(() => window.location.hash);
  const [mode, setMode] = useState<DemoMode | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [simVersion, setSimVersion] = useState(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [gatewayStatus, setGatewayStatus] = useState<GatewayConfigStatus>({
    enabled: false,
    configured: false,
    reason: "Verificando disponibilidad del transporte local…",
  });

  useEffect(() => {
    const syncRoute = () => {
      const resolved = resolveRouteFromLocation(window.location.hash, window.location.pathname);
      setRoute(resolved);
      setHashSnapshot(window.location.hash);
    };

    if (!window.location.hash) {
      const initial = resolveRouteFromLocation("", window.location.pathname);
      const targetHash = routeToHash(initial);
      window.history.replaceState(null, "", `${targetHash}`);
      setHashSnapshot(targetHash);
    }

    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, []);

  useEffect(() => {
    if (!statusNotice) return;
    const timer = window.setTimeout(() => setStatusNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [statusNotice]);

  useEffect(() => {
    let active = true;
    void checkGatewayStatus().then((status) => {
      if (!active) return;
      setGatewayStatus(status);
      setMode(status.configured ? "gateway" : "simulation");
    });
    return () => {
      active = false;
    };
  }, []);

  const request = useMemo(() => createApiRequest(mode ?? "simulation"), [mode]);
  const gatewayLabel = gatewayStatus.viaSsh ? "Azure · Gateway KrakenD" : "Gateway KrakenD local";

  const handleNavigate = (nextRoute: RouteKey) => {
    setRoute(nextRoute);
    const targetHash = routeToHash(nextRoute);
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  };

  const handleResetSimulation = () => {
    resetSimulationState();
    setSimVersion((prev) => prev + 1);
    setStatusNotice("Datos de demostración restablecidos (cartelera, pases QR, ingresos y reventas).");
  };

  const handleModeChange = (nextMode: DemoMode) => {
    if (nextMode === "gateway" && !gatewayStatus.configured) {
      return;
    }
    setMode(nextMode);
    setStatusNotice(
      nextMode === "gateway"
        ? "Modo gateway KrakenD activo."
        : "Modo de simulación interactiva activo.",
    );
  };

  const ActiveView =
    route === "comprador"
      ? BuyerView
      : route === "acceso"
        ? EntryView
        : route === "organizador"
          ? OrganizerView
          : AuditorView;

  const currentRouteDef = ROUTES.find((item) => item.key === route) ?? ROUTES[0];

  return (
    <div className="ps-shell">
      <a
        className="ps-skip-link"
        href="#workspace"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("workspace")?.focus();
        }}
      >
        Ir al espacio de trabajo
      </a>

      <header className="ps-masthead">
        <div className="ps-masthead__bar">
          <a
            href="#/comprador"
            className="ps-brand"
            onClick={(event) => {
              event.preventDefault();
              handleNavigate("comprador");
            }}
          >
            <span className="ps-brand__logo-wrap">
              <img
                src={LOGO_ASSET}
                alt="Logo oficial de Pase Seguro"
                className="ps-brand__logo"
              />
            </span>
            <span className="ps-brand__copy">
              <span className="ps-brand__title-row">
                <span className="ps-brand__name">Pase Seguro</span>
                <span className="ps-brand__badge">Live Tickets</span>
              </span>
              <span className="ps-brand__tag">Tienda oficial de boletas, conciertos y espectáculos</span>
            </span>
          </a>

          <nav className="ps-nav" aria-label="Vistas por rol">
            <div className="ps-nav__list">
              {ROUTES.map((item) => {
                const isCurrent = item.key === route;
                return (
                  <a
                    key={item.key}
                    href={item.hash}
                    className={`ps-nav__item ${isCurrent ? "ps-nav__item--active" : ""}`}
                    aria-current={isCurrent ? "page" : undefined}
                    onClick={(event) => {
                      event.preventDefault();
                      handleNavigate(item.key);
                    }}
                  >
                    <span className="ps-nav__icon">
                      <RouteIcon routeKey={item.key} />
                    </span>
                    <span className="ps-nav__text">
                      <span className="ps-nav__label">{item.label}</span>
                      <span className="ps-nav__scope">{item.scope}</span>
                    </span>
                  </a>
                );
              })}
            </div>
          </nav>

          <div className="ps-masthead__controls">
            <span
              className={`ps-mode-indicator ${mode === "gateway" ? "ps-mode-indicator--live" : ""}`}
              aria-live="polite"
            >
              <span className="ps-mode-indicator__dot" aria-hidden="true" />
              {mode === null ? "Comprobando conexión…" : mode === "gateway" ? gatewayLabel : "Simulación activa"}
            </span>

            {mode === "simulation" && (
              <button
                type="button"
                className="ps-header-btn"
                onClick={handleResetSimulation}
                title="Restablecer cartelera, boletas y pases de demostración"
              >
                Reiniciar demo
              </button>
            )}

            <button
              type="button"
              className="ps-header-btn"
              aria-expanded={configOpen}
              aria-controls="ps-config-panel"
              onClick={() => setConfigOpen((prev) => !prev)}
            >
              {configOpen ? "Cerrar entorno" : "Entorno"}
            </button>
          </div>
        </div>

        {configOpen && (
          <section
            id="ps-config-panel"
            className="ps-config-panel"
            aria-label="Configuración de entorno"
          >
            <div className="ps-config-panel__inner">
              <div className="ps-config-group">
                <span className="ps-config-group__title">Fuente de datos HTTP</span>
                <div className="ps-segmented" role="group" aria-label="Modo de operación">
                  <button
                    type="button"
                    className={`ps-segmented__btn ${mode === "simulation" ? "is-selected" : ""}`}
                    aria-pressed={mode === "simulation"}
                    disabled={mode === null}
                    onClick={() => handleModeChange("simulation")}
                  >
                    Simulación en navegador
                  </button>
                  <button
                    type="button"
                    className={`ps-segmented__btn ${mode === "gateway" ? "is-selected" : ""}`}
                    aria-pressed={mode === "gateway"}
                    disabled={!gatewayStatus.configured}
                    title={gatewayStatus.configured ? gatewayStatus.gatewayUrl : gatewayStatus.reason}
                    onClick={() => handleModeChange("gateway")}
                  >
                    {gatewayLabel}
                  </button>
                </div>
                <p className="ps-config-note">
                  {gatewayStatus.configured
                    ? `Fuente de datos: ${gatewayStatus.gatewayUrl}${gatewayStatus.viaSsh ? " mediante túnel SSH" : ""}.`
                    : gatewayStatus.reason ??
                      "Gateway local apagado. La simulación ejecuta todos los contratos OpenAPI y pases QR en local."}
                </p>
              </div>

              <div className="ps-config-group">
                <span className="ps-config-group__title">Ecosistema conectado</span>
                <p className="ps-config-note">
                  Taquilla, Control Puerta, Organizador y Auditoría comparten estado en tiempo real: compra tus boletas, llévalas al lector de acceso en un clic o audita su historial.
                </p>
              </div>
            </div>
          </section>
        )}
      </header>

      {statusNotice && (
        <div className="ps-toast-bar">
          <div className="ps-toast" role="status" aria-live="polite">
            <span>{statusNotice}</span>
            <button
              type="button"
              className="ps-toast__close"
              onClick={() => setStatusNotice(null)}
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      <main
        id="workspace"
        className="ps-workspace"
        tabIndex={-1}
        aria-label={`Espacio de trabajo: ${currentRouteDef.label}`}
      >
        <div key={route} className="ps-route-stage">
          {mode === null ? (
            <p role="status">Comprobando la conexión con el gateway…</p>
          ) : (
            <ViewErrorBoundary resetKey={`${route}:${mode}:${simVersion}:${hashSnapshot}`}>
              <ActiveView
                key={`${route}:${mode}:${simVersion}`}
                request={request}
                mode={mode}
              />
            </ViewErrorBoundary>
          )}
        </div>
      </main>

      <footer className="ps-footer">
        <div className="ps-footer__inner">
          <span className="ps-footer__brand">
            <img src={LOGO_ASSET} alt="" className="ps-footer__logo" aria-hidden="true" />
            <span>
              <strong>Pase Seguro Live</strong> · Tienda oficial de boletería, pases QR digitales y reventa protegida
            </span>
          </span>
          <span>Universidad Distrital · Clúster Pase Seguro</span>
        </div>
      </footer>
    </div>
  );
}
