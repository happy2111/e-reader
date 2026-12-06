import {
  useEffect,
  useRef,
  type CSSProperties,
  type MouseEventHandler,
  type ReactNode,
} from 'react';
import {
  applyGlass,
  type CssGlass,
  type GlassParams,
  type Preset,
  type Tone,
} from '../lensglass/index.js';

export interface LiquidGlassProps {
  preset?: Preset;
  params?: Partial<GlassParams>;
  tone?: Tone;
  interactive?: boolean;
  radius?: number;
  lens?: boolean;
  hidden?: boolean;
  as?: 'div' | 'button' | 'section' | 'label';
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  title?: string;
  onClick?: MouseEventHandler<HTMLElement>;
  children: ReactNode;
}

/**
 * React wrapper around @mohirlab/lensglass applyGlass() for live DOM Liquid Glass surfaces.
 */
export function LiquidGlass({
  preset = 'regular',
  params,
  tone = 'dark',
  interactive = true,
  radius,
  lens,
  hidden = false,
  as = 'div',
  className = '',
  style,
  ariaLabel,
  title,
  onClick,
  children,
}: LiquidGlassProps) {
  const elRef = useRef<HTMLElement | null>(null);
  const glassRef = useRef<CssGlass | null>(null);
  const paramsKey = JSON.stringify(params ?? {});

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;

    const initialParams = JSON.parse(paramsKey) as Partial<GlassParams>;
    const instance = applyGlass(el, {
      preset,
      params: initialParams,
      tone,
      interactive,
      radius,
      lens,
      hidden,
    });
    glassRef.current = instance;

    return () => {
      instance.destroy();
      glassRef.current = null;
    };
    // Mount once; updates are pushed cleanly through instance.update() below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const parsedParams = JSON.parse(paramsKey) as Partial<GlassParams>;
    glassRef.current?.update({
      preset,
      params: parsedParams,
      tone,
      interactive,
      radius,
      lens,
      hidden,
      replace: true,
    });
  }, [preset, paramsKey, tone, interactive, radius, lens, hidden]);

  const commonProps = {
    className,
    style,
    'aria-label': ariaLabel,
    title,
    onClick: onClick as MouseEventHandler<HTMLElement> | undefined,
  };

  if (as === 'button') {
    return (
      <button
        ref={(node) => {
          elRef.current = node;
        }}
        type="button"
        {...commonProps}
      >
        {children}
      </button>
    );
  }

  if (as === 'section') {
    return (
      <section
        ref={(node) => {
          elRef.current = node;
        }}
        {...commonProps}
      >
        {children}
      </section>
    );
  }

  if (as === 'label') {
    return (
      <label
        ref={(node) => {
          elRef.current = node;
        }}
        {...commonProps}
      >
        {children}
      </label>
    );
  }

  return (
    <div
      ref={(node) => {
        elRef.current = node;
      }}
      {...commonProps}
    >
      {children}
    </div>
  );
}
