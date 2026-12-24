import type { DetailedHTMLProps, HTMLAttributes } from "react";

export interface MathfieldElementInstance extends HTMLElement {
  value: string;
  getValue: (format?: "latex" | "math-json" | "ascii-math") => string;
  setValue: (value: string) => void;
  insert: (latex: string) => void;
  focus: () => void;
  readOnly?: boolean;
  mathVirtualKeyboardPolicy?: "auto" | "manual" | "sandboxed";
}

declare module "react" {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "math-field": DetailedHTMLProps<
        HTMLAttributes<MathfieldElementInstance> & {
          value?: string;
          "read-only"?: boolean;
          "math-virtual-keyboard-policy"?: string;
        },
        MathfieldElementInstance
      >;
    }
  }
}
