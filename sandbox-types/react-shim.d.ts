// Minimal React typings used ONLY by tsconfig.sandbox.json (offline environment without @types/react).
declare module "react" {
  export type ReactNode = any;
  export type Dispatch<A> = (a: A) => void;
  export function useState<S>(init: S | (() => S)): [S, Dispatch<S | ((p: S) => S)>];
  export function useEffect(fn: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useRef<T>(init: T | null): { current: T | null };
  export function useMemo<T>(fn: () => T, deps: readonly unknown[]): T;
  export function useCallback<T extends (...a: any[]) => any>(fn: T, deps: readonly unknown[]): T;
}
declare module "react/jsx-runtime" { export const jsx: any; export const jsxs: any; export const Fragment: any; }
declare module "react-dom/client" { export function createRoot(el: Element): { render(n: any): void }; }
declare namespace JSX { interface IntrinsicElements { [tag: string]: any } interface IntrinsicAttributes { key?: any } type Element = any; }
