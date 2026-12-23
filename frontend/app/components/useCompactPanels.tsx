import { useSyncExternalStore } from "react";

const compactPanels = new Set<string>(); //outside of react state, as the panels unmount whenever the connection drops
const listeners = new Map<() => void, string>(); //to the name of the panel listening, so also the panels on screen

function setPanelCompact(name: string, isCompact: boolean) {
    if (isCompact)
        compactPanels.add(name);
    else
        compactPanels.delete(name);
}

export function togglePanel(name: string) {
    setPanelCompact(name, !compactPanels.has(name));
    listeners.forEach((_name, callback) => callback());
}

//All go the same way: to half height if any is at full height, otherwise back to full
export function toggleAllPanels() {
    const names = [...listeners.values()];
    const isCompact = names.some((name) => !compactPanels.has(name));
    names.forEach((name) => setPanelCompact(name, isCompact));
    listeners.forEach((_name, callback) => callback());
}

export function useIsPanelCompact(name: string) {
    return useSyncExternalStore(
        (callback) => {
            listeners.set(callback, name);
            return () => listeners.delete(callback);
        },
        () => compactPanels.has(name),
        () => false
    );
}
