// The Vault mark and the few symbols the app uses, drawn on a 24-unit grid.
import type { ReactNode } from "react";
import type { Kind } from "./api";

const draw = (paths: ReactNode) => () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths}
  </svg>
);

export const Search = draw(<><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>);
export const Plus = draw(<path d="M12 5v14M5 12h14" />);
export const Back = draw(<path d="M14.5 5.5 8 12l6.5 6.5" />);
export const Forward = draw(<path d="m9.5 5.5 6.5 6.5-6.5 6.5" />);
export const Edit = draw(<path d="M4.5 19.5h4L19 9a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3Z" />);
export const Sliders = draw(<><path d="M4 8h8M18 8h2M4 16h2M12 16h8" /><circle cx="15" cy="8" r="2.6" /><circle cx="9" cy="16" r="2.6" /></>);
export const Lock = draw(<><rect x="5" y="10.5" width="14" height="9.5" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></>);
export const Copy = draw(<><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 5.5a1.5 1.5 0 0 0-1.5-1.5H6A2 2 0 0 0 4 6v8a1.5 1.5 0 0 0 1.5 1.5" /></>);
export const Done = draw(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const Eye = draw(<><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></>);
export const EyeOff = draw(<path d="M4 4l16 16M9.8 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.7 3.4M6.2 7.3A15.5 15.5 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.3-1.1" />);
export const Again = draw(<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4.5V9H15" />);

const kinds: Record<Kind, () => ReactNode> = {
  login: draw(<><circle cx="8" cy="12" r="4" /><path d="M12 12h8.5v3.5M16.5 12v2.5" /></>),
  note: draw(<path d="M6 4h12v16H6zM9.5 9h5M9.5 13h5" />),
  card: draw(<><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M3 10h18M7 14.5h3" /></>),
  phrase: draw(<path d="M4 7h4M4 12h4M4 17h4M11 7h3M11 12h3M11 17h3M17 7h3M17 12h3M17 17h3" />),
  contact: draw(<><circle cx="12" cy="8.5" r="3.8" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></>),
};
export const KindIcon = ({ of }: { of: Kind }) => kinds[of]();

export const Mark = ({ width = 36 }: { width?: number }) => (
  <svg className="mark" width={width} height={width} viewBox="0 0 36 36" aria-hidden="true">
    <path fill="none" stroke="currentColor" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" d="M5 5H22A9 9 0 0 1 31 14V31" />
    <circle cx="5" cy="18" r="5" fill="#ff5a1f" />
    <circle cx="18" cy="18" r="5" fill="#ff9b3d" />
    <circle cx="18" cy="31" r="5" fill="#ffc07a" />
  </svg>
);
