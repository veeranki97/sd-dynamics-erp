// Upstream-inspired "Starting again..." & Windows Vista-style orbital SD logo spinner.
// Used on initial app boot (App.jsx), server restart, and same-window self-update.
import { useEffect, useState } from 'react';

const VISTA_STYLES = `
@keyframes sdVistaOrbit {
  from { transform: rotate(0deg); }
  to   { transform: rotate(360deg); }
}
@keyframes sdVistaPulse {
  0%, 100% { opacity: 0.55; transform: scale(1); }
  50%      { opacity: 0.95; transform: scale(1.06); }
}
@keyframes sdVistaSheen {
  0%   { transform: translateX(-120%) skewX(-18deg); opacity: 0; }
  35%  { opacity: 0.35; }
  70%  { opacity: 0; }
  100% { transform: translateX(180%) skewX(-18deg); opacity: 0; }
}
`;

/**
 * Windows Vista-style glossy SD badge surrounded by a luminous spinning orbital ring.
 */
export function VistaLogoRing({ size = 84 }) {
  const badgeSize = Math.round(size * 0.62);
  const fontSize = Math.round(badgeSize * 0.4);
  const radius = Math.round(badgeSize * 0.27);
  return (
    <div
      aria-hidden="true"
      style={{
        position: 'relative',
        width: size,
        height: size,
        display: 'grid',
        placeItems: 'center',
        flexShrink: 0,
      }}
    >
      <style>{VISTA_STYLES}</style>
      {/* Soft ambient Vista glow halo */}
      <div
        style={{
          position: 'absolute',
          inset: -6,
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(56,189,248,0.28) 0%, rgba(37,99,235,0.12) 48%, transparent 72%)',
          animation: 'sdVistaPulse 2.4s ease-in-out infinite',
          pointerEvents: 'none',
        }}
      />
      {/* Subtle static glass track ring */}
      <div
        style={{
          position: 'absolute',
          inset: 2,
          borderRadius: '50%',
          border: '2px solid rgba(148,163,184,0.28)',
          boxShadow: 'inset 0 0 8px rgba(37,99,235,0.08)',
        }}
      />
      {/* Luminous Vista spinning orbital arc */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: '50%',
          background: 'conic-gradient(from 0deg, transparent 0deg, transparent 190deg, rgba(56,189,248,0.45) 265deg, #2563eb 325deg, #60a5fa 352deg, #e0f2fe 360deg)',
          WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3px))',
          mask: 'radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3px))',
          animation: 'sdVistaOrbit 1.05s cubic-bezier(0.45, 0.05, 0.55, 0.95) infinite',
          filter: 'drop-shadow(0 0 6px rgba(56,189,248,0.55))',
        }}
      />
      {/* Glossy royal-blue SD emblem */}
      <div
        style={{
          position: 'relative',
          overflow: 'hidden',
          width: badgeSize,
          height: badgeSize,
          borderRadius: radius,
          display: 'grid',
          placeItems: 'center',
          background: 'linear-gradient(160deg, #3b82f6 0%, #2563eb 48%, #1d4ed8 100%)',
          color: '#ffffff',
          fontWeight: 800,
          fontSize,
          letterSpacing: '0.02em',
          boxShadow: '0 8px 22px rgba(37,99,235,0.38), inset 0 1px 1px rgba(255,255,255,0.45)',
          border: '1px solid rgba(255,255,255,0.22)',
        }}
      >
        {/* Top glass reflection */}
        <span
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: '46%',
            background: 'linear-gradient(180deg, rgba(255,255,255,0.32) 0%, rgba(255,255,255,0.04) 100%)',
            pointerEvents: 'none',
          }}
        />
        {/* Animated specular sheen */}
        <span
          style={{
            position: 'absolute',
            inset: 0,
            background: 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.55) 50%, transparent 100%)',
            animation: 'sdVistaSheen 3.2s ease-in-out infinite',
            pointerEvents: 'none',
          }}
        />
        <span style={{ position: 'relative', zIndex: 1 }}>SD</span>
      </div>
    </div>
  );
}

export default function RestartingSplash({
  open,
  title = 'SD Dynamics',
  message = 'Starting again…',
  subNote = '',
  steps = null,
  activeStep = 0,
  autoReload = true,
  initialDelayMs = 1800,
}) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!open || !autoReload) return undefined;
    let cancelled = false;
    let sawDown = false;
    const startedAt = Date.now();

    const tick = setInterval(() => {
      if (!cancelled) setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);

    const pollTimer = setTimeout(async function poll() {
      if (cancelled) return;
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok && (sawDown || (Date.now() - startedAt) > 4500)) {
          window.location.reload();
          return;
        }
      } catch {
        sawDown = true;
      }
      if (!cancelled && (Date.now() - startedAt) < 90000) {
        setTimeout(poll, 1000);
      }
    }, initialDelayMs);

    return () => {
      cancelled = true;
      clearInterval(tick);
      clearTimeout(pollTimer);
    };
  }, [open, autoReload, initialDelayMs]);

  if (!open) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 20000,
        background: 'radial-gradient(circle at 50% 42%, #ffffff 0%, #eff6ff 42%, #e2e8f0 100%)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      }}
    >
      <div style={{ marginBottom: 18 }}>
        <VistaLogoRing size={96} />
      </div>

      <h1 style={{ margin: '0 0 8px', fontSize: 24, fontWeight: 750, color: '#0f172a', letterSpacing: '-0.025em' }}>
        {title}
      </h1>

      <div style={{ color: '#334155', fontSize: 14.5, fontWeight: 550, textAlign: 'center' }}>
        {message}
      </div>

      {Array.isArray(steps) && steps.length > 0 && (
        <div
          style={{
            marginTop: 18,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            justifyContent: 'center',
          }}
        >
          {steps.map((label, idx) => {
            const done = idx < activeStep;
            const cur = idx === activeStep;
            return (
              <span
                key={label}
                style={{
                  fontSize: 11.5,
                  fontWeight: cur ? 700 : 500,
                  padding: '4px 10px',
                  borderRadius: 999,
                  background: done ? '#dcfce7' : cur ? '#dbeafe' : 'rgba(255,255,255,0.72)',
                  color: done ? '#15803d' : cur ? '#1d4ed8' : '#64748b',
                  border: `1px solid ${done ? '#86efac' : cur ? '#93c5fd' : '#cbd5e1'}`,
                  transition: 'all 0.25s ease',
                }}
              >
                {done ? '✓ ' : cur ? '● ' : ''}{label}
              </span>
            );
          })}
        </div>
      )}

      {(subNote || elapsedSec >= 10) && (
        <p style={{ margin: '14px 0 0', fontSize: 12.5, color: '#64748b', textAlign: 'center', maxWidth: 420, lineHeight: 1.45 }}>
          {subNote || 'Still starting up — your books are kept safe. This window refreshes automatically in a moment.'}
        </p>
      )}

      <div
        style={{
          position: 'fixed',
          bottom: 22,
          left: 0,
          right: 0,
          textAlign: 'center',
          fontSize: 12,
          color: '#64748b',
          fontWeight: 500,
        }}
      >
        App developed by Bharat
      </div>
    </div>
  );
}
