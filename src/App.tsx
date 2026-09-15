import { useEffect } from "react";
import { ChatView } from "./ui/chat/ChatView";
import { Composer } from "./ui/chat/Composer";
import { SessionDrawer } from "./ui/drawer/SessionDrawer";
import { GreenRoomModal } from "./ui/green-room/GreenRoomModal";
import { AppShell } from "./ui/layout/AppShell";
import { LibraryView } from "./ui/library/LibraryView";
import { SessionsView } from "./ui/sessions/SessionsView";
import { SettingsView } from "./ui/settings/SettingsView";
import { useAppStore } from "./ui/store";

export function App() {
	const ready = useAppStore(s => s.ready);
	const activeTab = useAppStore(s => s.activeTab);
	const init = useAppStore(s => s.init);

	useEffect(() => {
		void init();
	}, [init]);

	if (!ready) {
		return (
			<div style={{ padding: "24px", textAlign: "center" }}>
				Loading Sloppy Pub v3...
			</div>
		);
	}

	return (
		<>
			<AppShell footer={activeTab === "chat" ? <Composer /> : undefined}>
				{activeTab === "chat" && <ChatView />}
				{activeTab === "sessions" && <SessionsView />}
				{activeTab === "library" && <LibraryView />}
				{activeTab === "settings" && <SettingsView />}
			</AppShell>
			<SessionDrawer />
			<GreenRoomModal />
		</>
	);
}

export default App;
