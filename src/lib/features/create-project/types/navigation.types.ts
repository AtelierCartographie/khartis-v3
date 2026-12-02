export interface ProjectNavigationOptions {
  onClose?: () => void;
}

export interface NavigateAfterActionOptions {
  /** An opened project shows its layout, page fitted to the screen. */
  showLayout?: boolean;
}

export interface ProjectNavigation {
  navigateAfterAction: (options?: NavigateAfterActionOptions) => Promise<void>;
}
