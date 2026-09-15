import { type ReactNode, useEffect, useRef } from "react";
import styles from "./BareModal.module.css";

interface BareModalProps {
	open: boolean;
	title: string;
	onClose: () => void;
	children: ReactNode;
	wide?: boolean;
}

/**
 * Native <dialog> modal with keyboard Escape and light-dismiss backdrop click.
 */
export function BareModal({ open, title, onClose, children, wide }: BareModalProps) {
	const dialogRef = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		if (open && !dialog.open) {
			dialog.showModal();
		} else if (!open && dialog.open) {
			dialog.close();
		}
	}, [open]);

	if (!open) return null;

	return (
		<dialog
			ref={dialogRef}
			className={`${styles.dialog} ${wide ? styles.wide : ""}`}
			onCancel={(e) => {
				e.preventDefault();
				onClose();
			}}
			onClick={(e) => {
				if (e.target === dialogRef.current) onClose();
			}}
		>
			<div className={styles.inner}>
				<header className={styles.header}>
					<h2 className={styles.title}>{title}</h2>
					<button type="button" onClick={onClose} aria-label="Close modal">
						Close
					</button>
				</header>
				<div className={styles.body}>{children}</div>
			</div>
		</dialog>
	);
}
