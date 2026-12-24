import { createSlice } from '@reduxjs/toolkit'

export type AlarmProfile = {
    index: number;
    name: string;
    sensorsThatTriggerAlarm?: string[]; //if not included, all alarms are to be enabled
    missingDevicesThatTriggerAlarm?: string[];
    alarmOutputDevices?: string[];
    alarmTimeLengthSec: number;
    playSound?: string;
    playSoundVolume?: number;
}

export type AlarmProfilesResponse = {
    profiles: AlarmProfile[];
};

export type StatusResponse = {
    armStatus: string;
    alarmStatus: string;
    garageOpen: boolean;
    profile: string;
    profileNumber: string;
    currentTriggeredDevices: string[];
    currentMissingDevices: string[];
    everTriggeredWithinAlarmCycle: string[];
    everTriggeredWithinArmCycle: string[];
    everMissingWithinArmCycle: string[];
    everMissingDevices: string[];
    memberCount: number;
    memberDevices: string[];
    memberDevicesReadable: string[];
    quickSetAlarmProfiles: number[];
    smtpProfile?: string; //smtp fields are absent if the email plugin failed to load
    smtpProfiles?: string[];
    smtpBatchSeconds?: number; //of the selected profile
    smtpError?: string | null;
}

export interface AppState {
    priorStatus: StatusResponse | null
    status: StatusResponse;
    alarmProfiles: AlarmProfilesResponse;
    isConnected: boolean;
    isError: boolean;
    isLoaded: boolean;
}

export type AppStateSlice = {
  appState: AppState
}

const initialState: AppState = {
  priorStatus: null,
  status: {
    armStatus: "",
    alarmStatus: "",
    garageOpen: false,
    profile: "",
    profileNumber: "",
    currentTriggeredDevices: [],
    currentMissingDevices: [],
    everTriggeredWithinAlarmCycle: [],
    everTriggeredWithinArmCycle: [],
    everMissingWithinArmCycle: [],
    everMissingDevices: [],
    memberCount: 0,
    memberDevices: [],
    memberDevicesReadable: [],
    quickSetAlarmProfiles: []
  },
  alarmProfiles: {
    profiles: []
  },
  isConnected: false,
  isError: false,
  isLoaded: false
};

export const AppStateSlice = createSlice({
  name: 'appState',
  initialState: initialState,
  reducers: {
    setStatus: (state, action) => {
      state.priorStatus = state.status
      state.status = action.payload
    },
    setAlarmProfiles: (state, action) => {
      state.alarmProfiles = action.payload
    },
    setIsConnected: (state, action) => {
      state.isConnected = action.payload
    },
    setIsError: (state, action) => {
      state.isError = action.payload
      if (action.payload === true) { //reset state on error/disconnect
        state.priorStatus = state.status;
        state.status = initialState.status;
      }
    },
    setIsLoaded: (state, action) => {
      state.isLoaded = action.payload
    }
  },
})

// Action creators are generated for each case reducer function
export const { setStatus, setAlarmProfiles, setIsConnected, setIsError, setIsLoaded } = AppStateSlice.actions

export default AppStateSlice.reducer