import type { ReactNode } from "react";
import { type AppTab, useAppStore } from "../store";
import styles from "./AppShell.module.css";

interface AppShellProps {
	children: ReactNode;
	footer?: ReactNode;
}

const TABS: Array<{ id: AppTab; label: string }> = [
	{ id: "chat", label: "Chat" },
	{ id: "sessions", label: "Sessions" },
	{ id: "library", label: "Library" },
	{ id: "settings", label: "Settings" },
];

export function AppShell({ children, footer }: AppShellProps) {
	const activeTab = useAppStore(s => s.activeTab);
	const setActiveTab = useAppStore(s => s.setActiveTab);
	const isDrawerOpen = useAppStore(s => s.isDrawerOpen);
	const setDrawerOpen = useAppStore(s => s.setDrawerOpen);
	const setGreenRoomOpen = useAppStore(s => s.setGreenRoomOpen);
	const session = useAppStore(s => s.controllerState?.session);
	const uiPrefs = useAppStore(s => s.uiPrefs);
	const saveUiPrefs = useAppStore(s => s.saveUiPrefs);

	const cycleTheme = () => {
		const next = uiPrefs.theme === "system" ? "light" : uiPrefs.theme === "light" ? "dark" : "system";
		void saveUiPrefs({ ...uiPrefs, theme: next });
	};

	return (
		<div className={styles.shell}>
			<header className={styles.header}>
				<nav className={styles.nav} aria-label="Main navigation">
					{TABS.map(tab => (
						<button
							key={tab.id}
							type="button"
							className={`${styles.navBtn} ${activeTab === tab.id ? styles.navBtnActive : ""}`}
							onClick={() => setActiveTab(tab.id)}
							aria-current={activeTab === tab.id ? "page" : undefined}
						>
							{tab.label}
						</button>
					))}
					<div className={styles.rightControls}>
						{activeTab === "chat" && session && (
							<>
								<button
									type="button"
									className={styles.utilBtn}
									onClick={() => setGreenRoomOpen(true)}
									title="Open out-of-character Green Room"
								>
									Green Room
								</button>
								<button
									type="button"
									className={`${styles.utilBtn} ${isDrawerOpen ? styles.navBtnActive : ""}`}
									onClick={() => setDrawerOpen(!isDrawerOpen)}
									title="Toggle World, Cast, Director & Pacing Inspector"
								>
									Inspector
								</button>
							</>
						)}
						<button
							type="button"
							className={styles.utilBtn}
							onClick={cycleTheme}
							title="Cycle color theme (system / light / dark)"
						>
							Theme:
							{" "}
							{uiPrefs.theme}
						</button>
					</div>
				</nav>
			</header>

			<main className={styles.main}>{children}</main>
			{footer && <div className={styles.footer}>{footer}</div>}
		</div>
	);
}
