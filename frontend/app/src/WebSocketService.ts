import * as Comlink from "comlink";
import { ComWorkerAPI } from "@/app/workers/ComWorker";
import { setStatus, setAlarmProfiles, setIsConnected, setIsError, setIsLoaded } from "@components/AppStateSlice";

let comAPI: Comlink.Remote<ComWorkerAPI> | null = null;
let lastClickTime: EpochTimeStamp = 0;
const timeout: number = 2500;

export type LoggedEvent = {
	id: number; //rises with each event
	at: number; //seconds since 1970
	event: string;
	source: string;
	text: string; //the event and its source as shown
	clearedAt: number | null;
}

export type EventPage = {
	events: LoggedEvent[]; //oldest first
	more: boolean; //there are others further in the direction that was asked for
	saved: boolean; //false: the controller can't write them to its storage
}

export type EventChanges = {
	events: LoggedEvent[]; //the new ones
	saved: boolean;
	clearedThrough?: number; //all up to this id were cleared
	clearedAt?: number;
}

/* eslint-disable no-unused-vars */
type EventListener = {
	onChanges: (changes: EventChanges) => void,
	onConnect: () => void
}
/* eslint-enable no-unused-vars */
const eventListeners = new Set<EventListener>();

// eslint-disable-next-line no-unused-vars, @typescript-eslint/no-explicit-any
export const initializeWebSocket = (dispatch: (action: any) => void) => {
  const worker = new Worker(new URL("@workers/ComWorker.ts", import.meta.url));
  comAPI = Comlink.wrap(worker);

  const statusHandler = (message: object): void => {
	console.log("Received status update");
	dispatch(setStatus(message));
	dispatch(setIsLoaded(true));
  };

  const eventChangesHandler = (message: object): void => {
	eventListeners.forEach((listener) => listener.onChanges(message as EventChanges));
  };

  const alarmProfilesHandler = (message: object): void => {
	console.log("Received alarm profiles update");
	dispatch(setAlarmProfiles(message));
  };

  // eslint-disable-next-line no-unused-vars
  const handlerMappings: Record<string, (data: object) => void> = {
	'postStatus': statusHandler,
	'postEventChanges': eventChangesHandler,
	'postAlarmProfiles': alarmProfilesHandler
  };

  const socketIOErrorHandler = (): void => {
	dispatch(setIsError(true));
	dispatch(setIsConnected(false));
	dispatch(setIsLoaded(false));
  };

  const socketIOMessageHandler = (message: { data: { message: object }, eventName: string }): void => {
	dispatch(setIsError(false));

	if (message.eventName in handlerMappings) {
	  handlerMappings[message.eventName](message.data.message);
	}
  };

  const socketIOConnectHandler = (): void => {
	dispatch(setIsConnected(true));
	eventListeners.forEach((listener) => listener.onConnect());
  };

  comAPI.setupWebSockets(
	Object.keys(handlerMappings),
	Comlink.proxy(socketIOMessageHandler),
	Comlink.proxy(socketIOErrorHandler),
	Comlink.proxy(socketIOConnectHandler)
  );

  return () => {
	worker.terminate();
  };
};

/** Calls onChanges for new and cleared events, and onConnect when some may have been missed. Returns how to stop. */
// eslint-disable-next-line no-unused-vars
export const onEventChanges = (onChanges: (changes: EventChanges) => void, onConnect: () => void) => {
  const listener = { onChanges, onConnect };
  eventListeners.add(listener);
  return () => {
	eventListeners.delete(listener);
  };
};

/** The events just before or just after the one with this id, or the latest of all. Oldest first */
export type EventFilter = {
	includeCleared: boolean;
	words: string[]; //events have all of these
	timeZone: string; //the words can be from the time as shown here
}

export const getEvents = async (request: { before?: number, after?: number } & EventFilter): Promise<EventPage> => {
  if (!comAPI) throw new Error("Not connected yet");
  return await comAPI.request('getEvents', request) as EventPage;
};

export const emitGarageDoorToggleEvent = () => {
  if (comAPI) {
	comAPI.emitEvent('toggleGarageDoorState', {message: undefined});
  }
};

export const emitArmEvent = () => {
	if (comAPI) {
		if (lastClickTime > Date.now() - timeout) return; //don't allow clicks that are frequent
		lastClickTime = Date.now();
		comAPI.emitEvent('arm', {message: undefined});
	}
};

export const emitArmAndChangeProfileEvent = (profileId: number, isArmed: boolean) => {
	emitChangeProfileEvent(profileId);
		
	if (!isArmed) {
		setTimeout(()=>{
			comAPI?.emitEvent('arm', {message: undefined});
		}, 1000);
	}
};

export const emitChangeProfileEvent = (profileId: number) => {
	if (comAPI) {
		if (lastClickTime > Date.now() - timeout) return; //don't allow clicks that are frequent
		lastClickTime = Date.now();

		comAPI.emitEvent('setAlarmProfile', {message: profileId});		
	}
};

export const emitChangeSmtpProfileEvent = (profileName: string) => {
	if (comAPI) {
		comAPI.emitEvent('setSmtpProfile', {message: profileName});
	}
};

export const emitDisarmEvent = () => {
	if (comAPI) {
		if (lastClickTime > Date.now() - timeout) return; //don't allow clicks that are frequent
		lastClickTime = Date.now();
		comAPI.emitEvent('disarm', {message: undefined});
	}
};

export const emitGetAttentionEvent = () => {
	if (comAPI) {
		comAPI.emitEvent('checkPhones', {message: undefined});
	}
};

export const emitTestAlarmEvent = () => {
	if (comAPI) {
		comAPI.emitEvent('alarmSoundOn', {message: undefined});
	}
};

export const emitClearDataEvent = () => {
	if (comAPI) {
		comAPI.emitEvent('clearOldData', {message: undefined});
	}
};

export const emitSendSpecialOnce = (message: string) => {
	if (comAPI) {
		comAPI.emitEvent('cansendsingle', {message: message});
	}
};

export const emitSendSpecialRepeatedly = (message: string) => {
	if (comAPI) {
		comAPI.emitEvent('cansendrepeatedly', {message: message});
	}
};

export const emitStopSendingSpecial = () => {
	if (comAPI) {
		comAPI.emitEvent('canstopsending', {message: undefined});
	}
};