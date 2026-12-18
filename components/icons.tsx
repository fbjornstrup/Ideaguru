import type { SVGProps } from "react";

/** Thin line icons, all drawn the same way so they sit quietly together. */
function Icon({ children, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

type Props = SVGProps<SVGSVGElement>;

export const NotesIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M5 6.5h14M5 12h14M5 17.5h9" />
  </Icon>
);
export const ChatIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M4.5 12a7.5 7 0 1 1 3.4 5.9L4.5 19l.9-3.4A6.8 6.8 0 0 1 4.5 12Z" />
  </Icon>
);
export const SettingsIcon = (props: Props) => (
  <Icon {...props}>
    <circle cx="12" cy="8" r="3.2" />
    <path d="M5.5 19.5a6.5 6.5 0 0 1 13 0" />
  </Icon>
);
export const BackIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M14.5 5.5 8 12l6.5 6.5" />
  </Icon>
);
export const CloseIcon = (props: Props) => (
  <Icon {...props}>
    <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />
  </Icon>
);
export const SearchIcon = (props: Props) => (
  <Icon {...props}>
    <circle cx="11" cy="11" r="5.5" />
    <path d="m15.2 15.2 4 4" />
  </Icon>
);
export const FolderIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M4 7.5a1.5 1.5 0 0 1 1.5-1.5h3.7l1.8 2h7.5A1.5 1.5 0 0 1 20 9.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5Z" />
  </Icon>
);
export const CheckIcon = (props: Props) => (
  <Icon {...props}>
    <path d="m6 12.5 4 4 8-9" />
  </Icon>
);
export const ChevronIcon = (props: Props) => (
  <Icon {...props}>
    <path d="m9.5 6 6 6-6 6" />
  </Icon>
);
export const SendIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M12 19V5.5M6.5 11 12 5.5 17.5 11" />
  </Icon>
);
export const SparkIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M12 4.5v4M12 15.5v4M4.5 12h4M15.5 12h4M7 7l2.3 2.3M14.7 14.7 17 17M17 7l-2.3 2.3M9.3 14.7 7 17" />
  </Icon>
);
export const PlayIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M8.5 6.5v11l9-5.5Z" />
  </Icon>
);
export const PauseIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M9 6.5v11M15 6.5v11" />
  </Icon>
);
