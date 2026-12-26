/// <reference types="vite/client" />
import { useId, useState, type ReactElement, type ReactNode } from 'react';
import '../../styles/tokens.css';
import type { CatalogGroup, CatalogRenderContext } from '../catalog-types';

interface ColorTokenDef {
  readonly token: string;
  readonly value: string;
  readonly role: string;
  readonly isBorder?: boolean;
}

const SURFACE_TOKENS: readonly ColorTokenDef[] = [
  { token: '--bg', value: '#141312', role: 'Root window backdrop' },
  { token: '--window', value: '#161412', role: 'App shell window surface' },
  { token: '--sidebar', value: '#171513', role: 'Sidebar rail background' },
  { token: '--card', value: '#22201c', role: 'Primary card surface' },
  { token: '--card-2', value: '#302c27', role: 'Elevated control / button surface' },
  { token: '--surface-well', value: '#12110f', role: 'Recessed inputs, console & metric wells' },
  { token: '--border', value: '#3f3a33', role: 'Stone borders & dividers', isBorder: true },
  { token: '--border-dark', value: '#0a0908', role: 'Outer crisp pixel outline', isBorder: true },
];

const INK_AND_ACCENT_TOKENS: readonly ColorTokenDef[] = [
  { token: '--text', value: '#f2ede4', role: 'Primary foreground text' },
  { token: '--muted', value: '#b8afa0', role: 'Secondary & helper text' },
  { token: '--emerald', value: '#17dd62', role: 'Primary action & active host' },
  { token: '--emerald-dim', value: 'rgba(23, 221, 98, 0.14)', role: 'Emerald subtle tint' },
  { token: '--sky', value: '#4aedd9', role: 'Friend hosting & sync progress' },
  { token: '--sky-dim', value: 'rgba(74, 237, 217, 0.13)', role: 'Diamond / sky subtle tint' },
  { token: '--amber', value: '#fcee4b', role: 'Warnings & retry states' },
  { token: '--amber-dim', value: 'rgba(252, 238, 75, 0.13)', role: 'Gold / amber subtle tint' },
  { token: '--rose', value: '#ff3b30', role: 'Danger & error states' },
  { token: '--rose-dim', value: 'rgba(255, 59, 48, 0.14)', role: 'Redstone / rose subtle tint' },
];

const STATUS_PILL_DEFS: ReadonlyArray<{
  readonly variant: string;
  readonly label: string;
  readonly meaning: string;
}> = [
  { variant: 'idle', label: 'Idle', meaning: 'World unlocked and ready to host' },
  { variant: 'hosting', label: 'Hosting', meaning: 'Active hosting session by this client' },
  { variant: 'friend', label: 'Friend Hosting', meaning: 'Lock held by another friend' },
  { variant: 'uploading', label: 'Uploading', meaning: 'Streaming world snapshot to R2' },
  { variant: 'busy', label: 'Checking / Starting', meaning: 'Transitional lifecycle operation' },
  { variant: 'retry', label: 'Retry Required', meaning: 'Upload failed or conflict pending' },
  { variant: 'fenced', label: 'Fenced', meaning: 'Lock epoch superseded by another host' },
  { variant: 'error', label: 'Error', meaning: 'Fatal host or configuration failure' },
];

function SheetSection({
  title,
  subtitle,
  children,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section style={{ display: 'grid', gap: '12px' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: '8px',
          borderBottom: '1px solid var(--border)',
          paddingBottom: '8px',
        }}
      >
        <h2
          style={{
            margin: 0,
            fontSize: '15px',
            fontWeight: 700,
            letterSpacing: '-0.01em',
            color: 'var(--text)',
          }}
        >
          {title}
        </h2>
        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>{subtitle}</span>
      </div>
      {children}
    </section>
  );
}

function SwatchGrid({
  heading,
  tokens,
}: {
  readonly heading: string;
  readonly tokens: readonly ColorTokenDef[];
}): ReactElement {
  return (
    <div style={{ display: 'grid', gap: '10px' }}>
      <h3
        style={{
          margin: 0,
          fontFamily: 'var(--mono)',
          fontSize: '11.5px',
          textTransform: 'uppercase',
          letterSpacing: '0.07em',
          color: 'var(--muted)',
        }}
      >
        {heading}
      </h3>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
          gap: '12px',
        }}
      >
        {tokens.map((item) => (
          <div
            key={item.token}
            className="card"
            style={{ padding: '12px', display: 'grid', gap: '10px' }}
          >
            <div
              aria-hidden="true"
              style={{
                height: '44px',
                borderRadius: 'var(--radius-sm)',
                background: item.isBorder ? 'var(--card)' : `var(${item.token})`,
                border: item.isBorder
                  ? `3px solid var(${item.token})`
                  : '1px solid rgba(255, 255, 255, 0.08)',
              }}
            />
            <div style={{ display: 'grid', gap: '3px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                }}
              >
                <code
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: '12.5px',
                    fontWeight: 700,
                    color: 'var(--text)',
                  }}
                >
                  {item.token}
                </code>
                <span
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: '11px',
                    color: 'var(--muted)',
                  }}
                >
                  {item.value}
                </span>
              </div>
              <span style={{ fontSize: '12px', color: 'var(--muted)' }}>{item.role}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function InputsPreview(): ReactElement {
  const defaultId = useId();
  const valueId = useId();
  const disabledId = useId();
  const [serverPath, setServerPath] = useState<string>('');
  const [worldName, setWorldName] = useState<string>('SMP Season 4');

  return (
    <div className="card" style={{ display: 'grid', gap: '16px', maxWidth: '540px' }}>
      <div style={{ display: 'grid', gap: '6px' }}>
        <label
          htmlFor={defaultId}
          style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--text)' }}
        >
          Default Input (Empty with Placeholder)
        </label>
        <input
          id={defaultId}
          type="text"
          className="input"
          value={serverPath}
          placeholder="/Users/alex/minecraft/smp-season-4"
          onChange={(event) => setServerPath(event.target.value)}
        />
      </div>

      <div style={{ display: 'grid', gap: '6px' }}>
        <label
          htmlFor={valueId}
          style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--text)' }}
        >
          Populated Input
        </label>
        <input
          id={valueId}
          type="text"
          className="input"
          value={worldName}
          onChange={(event) => setWorldName(event.target.value)}
        />
      </div>

      <div style={{ display: 'grid', gap: '6px' }}>
        <label
          htmlFor={disabledId}
          style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--muted)' }}
        >
          Disabled Input (Locked During Session)
        </label>
        <input
          id={disabledId}
          type="text"
          className="input"
          value="worldpass-smp-saves"
          disabled
          readOnly
        />
      </div>
    </div>
  );
}

function TokensSheet({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  return (
    <div style={{ display: 'grid', gap: '28px' }}>
      <SheetSection
        title="1. Color Palette & Surfaces"
        subtitle="CSS custom properties for surfaces, ink, and semantic accents"
      >
        <div style={{ display: 'grid', gap: '18px' }}>
          <SwatchGrid heading="Backgrounds, Surfaces & Borders" tokens={SURFACE_TOKENS} />
          <SwatchGrid heading="Typography & Semantic Accents" tokens={INK_AND_ACCENT_TOKENS} />
        </div>
      </SheetSection>

      <SheetSection
        title="2. Typography & Page Head"
        subtitle=".page-head layout alongside --font and --mono type scales"
      >
        <div style={{ display: 'grid', gap: '14px' }}>
          <div className="card">
            <div className="page-head" style={{ marginBottom: 0 }}>
              <div>
                <h1>Page Head Title (.page-head h1)</h1>
                <p>
                  Supporting page subtitle (.page-head p) describing the current workspace section.
                </p>
              </div>
              <span className="status-pill hosting" role="status">
                Hosting
              </span>
            </div>
          </div>

          <div className="card" style={{ display: 'grid', gap: '12px' }}>
            <div style={{ display: 'grid', gap: '4px' }}>
              <span
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: '11px',
                  color: 'var(--muted)',
                  textTransform: 'uppercase',
                }}
              >
                --font (UI Sans)
              </span>
              <div style={{ fontFamily: 'var(--font)', fontSize: '20px', fontWeight: 700 }}>
                WorldPass Zero-Overlap Hosting (20px Bold)
              </div>
              <div style={{ fontFamily: 'var(--font)', fontSize: '14px', color: 'var(--text)' }}>
                Body copy: Coordinates atomic R2 lease locks and playit.gg tunnels (14px Regular).
              </div>
              <div style={{ fontFamily: 'var(--font)', fontSize: '12.5px', color: 'var(--muted)' }}>
                Muted caption: Last snapshot uploaded 12 minutes ago (12.5px Muted).
              </div>
            </div>

            <div
              style={{
                borderTop: '1px solid var(--border)',
                paddingTop: '12px',
                display: 'grid',
                gap: '4px',
              }}
            >
              <span
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: '11px',
                  color: 'var(--muted)',
                  textTransform: 'uppercase',
                }}
              >
                --mono (Technical & Telemetry)
              </span>
              <div style={{ fontFamily: 'var(--mono)', fontSize: '14px', color: 'var(--sky)' }}>
                smp-season4.gl.joinmc.link:25565
              </div>
              <div style={{ fontFamily: 'var(--mono)', fontSize: '12.5px', color: 'var(--text)' }}>
                20260412T183000Z-e14 · sha256:9f86d081884c7d65
              </div>
            </div>
          </div>
        </div>
      </SheetSection>

      <SheetSection
        title="3. Button Variants"
        subtitle="Interactive and disabled states for .btn, .primary, .danger, and .amber"
      >
        <div className="card" style={{ display: 'grid', gap: '16px' }}>
          <div style={{ display: 'grid', gap: '8px' }}>
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: '11px',
                color: 'var(--muted)',
                textTransform: 'uppercase',
              }}
            >
              Enabled
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
              <button
                type="button"
                className="btn"
                onClick={() => ctx.notify('Clicked Default (.btn)')}
              >
                Default (.btn)
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => ctx.notify('Clicked Primary (.btn.primary)')}
              >
                Primary (.btn.primary)
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => ctx.notify('Clicked Danger (.btn.danger)')}
              >
                Danger (.btn.danger)
              </button>
              <button
                type="button"
                className="btn amber"
                onClick={() => ctx.notify('Clicked Amber (.btn.amber)')}
              >
                Amber (.btn.amber)
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gap: '8px' }}>
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: '11px',
                color: 'var(--muted)',
                textTransform: 'uppercase',
              }}
            >
              Disabled (:disabled)
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
              <button type="button" className="btn" disabled>
                Default Disabled
              </button>
              <button type="button" className="btn primary" disabled>
                Primary Disabled
              </button>
              <button type="button" className="btn danger" disabled>
                Danger Disabled
              </button>
              <button type="button" className="btn amber" disabled>
                Amber Disabled
              </button>
            </div>
          </div>
        </div>
      </SheetSection>

      <SheetSection
        title="4. Status Pills (All 8 Variants)"
        subtitle="Every .status-pill semantic state mapped from the host controller"
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
            gap: '12px',
          }}
        >
          {STATUS_PILL_DEFS.map((pill) => (
            <div
              key={pill.variant}
              className="card"
              style={{
                padding: '14px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: '8px',
              }}
            >
              <span className={`status-pill ${pill.variant}`} role="status">
                {pill.label}
              </span>
              <code
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: '11.5px',
                  color: 'var(--text)',
                }}
              >
                .status-pill.{pill.variant}
              </code>
              <span style={{ fontSize: '12px', color: 'var(--muted)' }}>{pill.meaning}</span>
            </div>
          ))}
        </div>
      </SheetSection>

      <SheetSection
        title="5. Cards, Banners & Inline Toast"
        subtitle="Surface containers (.card, .card.warn, .card.danger) and .toast"
      >
        <div style={{ display: 'grid', gap: '14px' }}>
          <div className="card">
            <strong style={{ display: 'block', marginBottom: '4px' }}>Standard Card (.card)</strong>
            <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
              Default content container with var(--card) background and var(--border) stroke.
            </span>
          </div>

          <div className="card warn" role="alert">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
              }}
            >
              <div>
                <strong style={{ display: 'block', marginBottom: '4px', color: 'var(--amber)' }}>
                  Warning Banner (.card.warn)
                </strong>
                <span style={{ fontSize: '13px' }}>
                  R2_RATE_LIMIT: Heartbeat retry succeeded after transient 429 response.
                </span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => ctx.notify('Dismissed warning banner preview')}
              >
                Dismiss
              </button>
            </div>
          </div>

          <div className="card danger" role="alert">
            <strong style={{ display: 'block', marginBottom: '4px', color: 'var(--rose)' }}>
              Danger Card (.card.danger)
            </strong>
            <span style={{ fontSize: '13px' }}>
              LOCK_FENCED: Another host acquired epoch 16; local server stopped safely.
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <div
              className="toast"
              role="status"
              aria-live="polite"
              style={{ position: 'static', bottom: 'auto', right: 'auto' }}
            >
              Uploaded snapshot 20260412T183000Z-e14 to R2.
            </div>
            <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
              Inline preview of .toast (rendered fixed bottom-right in AppShell)
            </span>
          </div>
        </div>
      </SheetSection>

      <SheetSection
        title="6. Form Inputs"
        subtitle="Monospace .input field in default, populated, and disabled states"
      >
        <InputsPreview />
      </SheetSection>
    </div>
  );
}

export const tokensCatalogGroup: CatalogGroup = {
  id: 'tokens',
  title: 'Design System & Tokens',
  description:
    'Core CSS custom properties, typography, buttons, status pills, surface cards, and form inputs defined in tokens.css.',
  items: [
    {
      id: 'tokens-sheet',
      title: 'All Tokens & Primitives Sheet',
      kind: 'tokens',
      description:
        'Single reference sheet combining color swatches, typography & .page-head, button variants, all 8 status pills, cards/banners/toast, and form inputs.',
      sourceFile: 'src/renderer/src/styles/tokens.css',
      render: (ctx) => <TokensSheet ctx={ctx} />,
    },
  ],
};
