/**
 * Stroke icons in the same idiom as the reference project: 24×24 viewBox,
 * `currentColor`, no fills except where a dot needs one. Keeping them local
 * avoids a dependency for the six icons this UI actually uses.
 */
import type { ReactElement, SVGProps } from 'react';

interface IconProps {
  size?: number;
}

const base = (size: number): SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
});

export function IconMoon({ size = 18 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <path d="M20 14.2A8.2 8.2 0 0 1 9.8 4 8.4 8.4 0 1 0 20 14.2Z" />
    </svg>
  );
}

export function IconSun({ size = 18 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4 17 7M7 17l-1.6 1.6" />
    </svg>
  );
}

export function IconLock({ size = 18 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <rect x="4.5" y="10.5" width="15" height="10" rx="3" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
      <circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconSend({ size = 20 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <path d="M3.5 11.5 20.5 4l-4.5 16.5-4.3-6.2-8.2-2.8Z" />
      <path d="m11.7 14.3 8.8-10.3" />
    </svg>
  );
}

export function IconCheck({ size = 15 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <path d="m4.5 12.5 4.8 4.8L19.5 6.8" />
    </svg>
  );
}

export function IconCopy({ size = 15 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <rect x="9" y="9" width="11" height="11" rx="2.6" />
      <path d="M15 5.5A2.5 2.5 0 0 0 12.5 3H6a2.5 2.5 0 0 0-2.5 2.5V13" />
    </svg>
  );
}

export function IconFlame({ size = 15 }: IconProps): ReactElement {
  return (
    <svg {...base(size)}>
      <path d="M12 21c3.6 0 6-2.4 6-5.6 0-4.3-4-5.7-3.2-11.4-3 1.1-4.4 3.6-4.4 5.8 0 1.4.4 2.2.4 2.2S9 10.6 8 9.4c-.9 1.5-2 3.4-2 6C6 18.6 8.4 21 12 21Z" />
    </svg>
  );
}

/**
 * The brand mark: a squircle speech seal cradling a four-pointed star, drawn
 * entirely from palette variables so it follows light and dark automatically.
 */
export function BrandMark({ size = 44 }: { size?: number }): ReactElement {
  // `useId` is not usable outside a component body, and these gradients are
  // static, so fixed ids are fine as long as only one mark is on screen.
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="sm-brand-bg" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--md-primary)" />
          <stop offset="100%" stopColor="var(--md-secondary)" />
        </linearGradient>
        <linearGradient id="sm-brand-star" x1="20" y1="16" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="var(--md-primary-container)" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="19" fill="url(#sm-brand-bg)" />
      <path
        d="M15.5 26.2C15.5 18.7 22.5 13.8 31.5 13.8C40.8 13.8 48.2 19.5 48.2 27.6C48.2 35.8 40.8 41.5 31.5 41.5C28.8 41.5 26.2 41 23.9 40.1L17.1 45.6C16.2 46.3 14.9 45.5 15.2 44.3L16.9 37.8C16 34.6 15.5 31 15.5 26.2Z"
        fill="#FFFFFF"
        fillOpacity="0.16"
      />
      <path
        d="M31.5 16.2C32.45 23.7 35.3 26.55 42.8 27.5C35.3 28.45 32.45 31.3 31.5 38.8C30.55 31.3 27.7 28.45 20.2 27.5C27.7 26.55 30.55 23.7 31.5 16.2Z"
        fill="url(#sm-brand-star)"
      />
      <circle cx="44.8" cy="18.2" r="3.6" fill="var(--md-tertiary-container)" />
    </svg>
  );
}
