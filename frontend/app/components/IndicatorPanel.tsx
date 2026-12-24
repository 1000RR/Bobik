"use client";
/* eslint-disable @next/next/no-img-element */
import React, { useRef, useState } from "react";
import Panel from "@components/Panel"
import { useDispatch, useSelector } from "react-redux";
import { AlarmProfilesResponse, AppStateSlice, setLocalSound, StatusResponse } from "./AppStateSlice";
import { emitChangeSmtpProfileEvent, emitGarageDoorToggleEvent } from "@src/WebSocketService";
import Image from "next/image";
import ParseUtils from "@src/ParseUtils";
import { togglePanel, useIsPanelCompact } from "@components/useCompactPanels";
import { useCircleLayout } from "@components/useCircleLayout";

export type DeviceDescriptor = {
    id: string,
    name: string,
    enabled: boolean,
    missing: boolean,
    triggered: boolean
};

const garageButtonTapTimesThreshold = 3; //CONST FOR CONSTANTS FILE
const doubleTapThresholdMsec = 400;
const smtpProfileReplyMsec = 3000; //how long the controller may take to report a newly picked profile
const smtpArmedColors = ["red", "orange", "yellow"];
const smtpOtherColors = ["green", "blue", "violet"];

//Profiles active only when armed get the severe end of the rainbow, the rest get the calm end. Off stays gray
const getSmtpColor = (profile: string, profiles: string[]) => {
    if (profile === "Off")
        return undefined;
    const isArmedOnly = (name: string) => name.startsWith("Armed");
    const colors = isArmedOnly(profile) ? smtpArmedColors : smtpOtherColors;
    const sameKind = profiles.filter(name => name !== "Off" && isArmedOnly(name) === isArmedOnly(profile));
    return colors[Math.max(0, sameKind.indexOf(profile)) % colors.length];
};

//Double tapping the space around the icons toggles between full and half height
const DoubleTapPanel: React.FC<{
    name: string,
    className?: string,
    children?: React.ReactNode
}> = ({ name, className, children }) => {
    const isCompact = useIsPanelCompact(name);
    const lastTapTime = useRef(-Infinity);

    const clickHandler = function(e: React.MouseEvent<HTMLDivElement>) {
        if ((e.target as Element).closest(".icon")) {
            lastTapTime.current = -Infinity;
            return;
        }
        if (e.timeStamp - lastTapTime.current > doubleTapThresholdMsec) {
            lastTapTime.current = e.timeStamp;
            return;
        }
        lastTapTime.current = -Infinity;
        togglePanel(name);
    };

    return (
        <Panel onClick={clickHandler} className={`double-tap-panel noselect ${isCompact ? "compact-panel" : ""} ${className ?? ""}`}>
            {children}
        </Panel>
    );
};

const SensorsPanel: React.FC<{
    className?: string
}> = ({ className }) => {
    const deviceList:Array<DeviceDescriptor> = [];

    const hasGarageDoorOpener = useSelector(function (state: AppStateSlice) { //TODO: this is hard coded, which isn't great, and assumes only one garage door opener. Establish relationships between garage door sensors and openers in schema
        return state.appState.status.memberDevicesReadable.some(
            (device: string) => 
                device.toLowerCase().includes("garage door opener"));
    });
    const stateDeviceList = useSelector(function (state: AppStateSlice) {
        return state.appState.status.memberDevicesReadable;
    }).slice(0).sort((a: string, b:string) => a.localeCompare(b));
    const garageOpen = useSelector(function (state: AppStateSlice) { 
        return (state.appState.status as StatusResponse).garageOpen;
    });
    const profileNumber = useSelector(function (state: AppStateSlice) { 
        return Number((state.appState.status as StatusResponse).profileNumber);
    });
    const myAlarmProfile = useSelector(function (state: AppStateSlice) { 
        return (state.appState.alarmProfiles as AlarmProfilesResponse).profiles[profileNumber];
    });
    const sensorsThatTriggerAlarm = myAlarmProfile?.sensorsThatTriggerAlarm;
    const missingDevices = useSelector(function (state: AppStateSlice) { 
        return state.appState.status.currentMissingDevices;
    });
    const triggeredDevicesWithinArmCycle = useSelector(function (state: AppStateSlice) {
        return state.appState.status.everTriggeredWithinArmCycle;
    });
    const triggeredDevices = useSelector(function (state: AppStateSlice) { 
        return state.appState.status.currentTriggeredDevices;
    });
    const alarmArmed = useSelector(function (state: AppStateSlice) { 
        return state.appState.status.armStatus === 'ARMED';
    });

    const clickCount = useRef(0);
    const clickTimeoutId = useRef<ReturnType<typeof setTimeout> | null>(null);
    const postClickTimeoutId = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [isButtonActivatedColor, setButtonActivatedColor] = useState(false);

    const garageDoorClickHandler = function(e: React.MouseEvent<HTMLDivElement, MouseEvent>) {
        e.currentTarget.blur()
        clickCount.current += 1;

        if (clickTimeoutId.current) {
          clearTimeout(clickTimeoutId.current);
        }

        if (clickCount.current === garageButtonTapTimesThreshold) {
          emitGarageDoorToggleEvent();
          clickCount.current = 0;
          setButtonActivatedColor(true);
          postClickTimeoutId.current = setTimeout(() => {
            setButtonActivatedColor(false);
          }, 1000);

        } else {
          clickTimeoutId.current = setTimeout(() => {
            clickCount.current = 0;
          }, 400);
        }
    };

    stateDeviceList?.forEach((device: string) => {
        let isSensorType = false;
        let isUnknownType = false;
        
        if (device.indexOf('SENSOR |') == 0)
            isSensorType = true;
        else if (device.indexOf('UNKNOWN |') == 0)
            isUnknownType = true;
        
        if (isSensorType || isUnknownType) {
            const name = ParseUtils.getDeviceNameFromDescriptor(device);
            const id = ParseUtils.getDeviceIdFromDescriptor(device);

            deviceList.push({
                name: `${name}${isUnknownType ? " " + id : ""}`,
                id: id,
                enabled: alarmArmed && (!sensorsThatTriggerAlarm || sensorsThatTriggerAlarm.includes(id)), //if sensorsThatTriggerAlarm not included, all alarms are supposed to be enabled
                missing: missingDevices && missingDevices.includes(id),
                triggered: triggeredDevices && triggeredDevices.includes(id),
            });
        }
    });

    return (
        <DoubleTapPanel name="sensors" className={className}>
            <div className={"no_select"} style={{zIndex: 1, position: "absolute", top: 0, left: 5}}>{`${deviceList.length} sensors`}</div>
            {/* <div className={"no_select"} style={{zIndex: 1, position: "absolute", top: 0, right: 5}}>{`Selected profile: ${myAlarmProfile?.name}`}</div> */}
            {deviceList.map(
                (sensorElement, index) => {
                    const isGarageDoor = sensorElement.name.toLowerCase().includes("garage car door");
                    const isntClickedGarageDoor = (isGarageDoor && !isButtonActivatedColor) || !isGarageDoor;
                    const hasAlarmedWithinArmPeriod = triggeredDevicesWithinArmCycle.includes(sensorElement.id);
                    return <div key={index} id={sensorElement.id} onClick={isGarageDoor && hasGarageDoorOpener ? garageDoorClickHandler : undefined} className={`${sensorElement.triggered && isntClickedGarageDoor ? " invertTransitions " : ""} ${isButtonActivatedColor && isGarageDoor ? "blueButton" : ""} thin_round_border status_icon_container_layout lower_opacity icon lowlight_gray noselect ${sensorElement.enabled && !sensorElement.missing ? " highlight_green " : ""} ${hasAlarmedWithinArmPeriod && !sensorElement.missing && !sensorElement.triggered ? " has_activated_during_alarm " : ""} ${(sensorElement.missing ? " highlight_red " : "")}`} >
                                {isGarageDoor && hasGarageDoorOpener
                                    ? <><IconLabel label={`quick tap ${garageButtonTapTimesThreshold}X`}/><img src={garageOpen ? "/assets/garage_open.png" : "/assets/garage_closed.png"} alt=""></img> </>
                                    : sensorElement.name}
                                <RequiredIcon required={!!myAlarmProfile?.missingDevicesThatTriggerAlarm?.includes(sensorElement.id)}/>
                                <DeviceId MyId={sensorElement.id}/>
                            </div>
                        
                }
            )}
        </DoubleTapPanel>
    );
};

const RequiredIcon: React.FC<{
    required: boolean
}> = ({ required }) => {
    return (required && <Image className="required-icon" src={"/assets/required.svg"} width={20} height={20} alt={""} title={"Required device. If this device goes missing when armed, an alarm will be triggered"}/>);
};

const DeviceId: React.FC<{
    MyId: string
}> = ({ MyId }) => {
    return (<div className="device-id" >{MyId}</div>);
};

const IconLabel: React.FC<{
    label: string
}> = ({ label }) => {
    return (<div className="icon-label" >{label}</div>);
};

const AlarmsPanel: React.FC<{
    className?: string
}> = ({ className}) => {
    const deviceList:Array<DeviceDescriptor> = [];

    const stateDeviceList = useSelector(function (state: AppStateSlice) {
        return state.appState.status.memberDevicesReadable;
    }).slice(0).sort((a: string, b:string) => a.localeCompare(b))

    const profileNumber = useSelector(function (state: AppStateSlice) { 
        return Number((state.appState.status as StatusResponse).profileNumber);
    });
    const myAlarmProfile = useSelector(function (state: AppStateSlice) { 
        return (state.appState.alarmProfiles as AlarmProfilesResponse).profiles[profileNumber];
    });
    const enabledAlarmDevices = myAlarmProfile?.alarmOutputDevices;
    const missingDevices = useSelector(function (state: AppStateSlice) { 
        return state.appState.status.currentMissingDevices;
    });
    const triggeredDevices = useSelector(function (state: AppStateSlice) { 
        return state.appState.status.currentTriggeredDevices;
    });
    const alarmArmed = useSelector(function (state: AppStateSlice) { 
        return state.appState.status.armStatus === 'ARMED';
    });

    stateDeviceList?.forEach((device: string) => {
        if (device.indexOf('ALARM |') == 0) {
            const name = device.substring(8, device.indexOf('| 0x')-1);
            const id = device.substring(device.indexOf('| 0x')+2);

            deviceList.push({
                name: name,
                id: id,
                enabled: alarmArmed && (!enabledAlarmDevices || enabledAlarmDevices.includes(id)),
                missing: missingDevices && missingDevices.includes(id),
                triggered: triggeredDevices && triggeredDevices.includes(id),
            });
        }
    });

    const hasEmail = useSelector((state: AppStateSlice) => !!state.appState.status.smtpProfiles); //not if the email plugin failed to load
    const isCompact = useIsPanelCompact("alarms");
    const { rowRef, circleRef, alarmsStyle, togglesStyle } = useCircleLayout(deviceList.length, hasEmail ? 2 : 1, isCompact ? 3.5 : 6);

    return (<DoubleTapPanel name="alarms" className={`alarms-panel ${className ?? ""}`}>
        <div ref={rowRef} className="circle-row">
            <div className="circle-group" style={alarmsStyle}>
                <div className="circle-group-header no_select">
                    <div>{`${deviceList.length} alarms`}</div>
                    <div>{Number.isInteger(myAlarmProfile?.alarmTimeLengthSec) ? (myAlarmProfile?.alarmTimeLengthSec > 0 ? `Alarm duration: ${myAlarmProfile?.alarmTimeLengthSec} sec` : 'Alarms while triggered') : ''}</div>
                </div>
                {deviceList.map((alarmElement, index) => (
                    <div key={index} className="circle-cell">
                        <div id={alarmElement.id} className={(alarmElement.triggered ? " invertTransitions " : "") + " thin_round_border status_icon_container_layout lower_opacity icon alarm-icon lowlight_gray" + (alarmElement.enabled ? " highlight_green " : "") + (alarmElement.missing ? " highlight_red " : "") + " noselect"} >
                            <div className={`alarm-icon-name ${alarmElement.name.split(" ").length > 3 ? "long" : ""}`}>{alarmElement.name}</div>
                            <RequiredIcon required={!!myAlarmProfile?.missingDevicesThatTriggerAlarm?.includes(alarmElement.id)}/>
                            <DeviceId MyId={alarmElement.id}/>
                        </div>
                    </div>
                ))}
            </div>
            <div className="circle-group circle-group-toggles" style={togglesStyle}>
                {hasEmail && <div className="circle-cell"><EmailIcon/></div>}
                <div ref={circleRef} className="circle-cell"><PingIcon/></div>
            </div>
        </div>
    </DoubleTapPanel>);
};

//A circle like those of the alarms, that switches to the next mode when tapped
const ModeIcon: React.FC<{
    mode: string,
    caption: string,
    color?: string, //none: off
    title: string,
    onClick: React.MouseEventHandler<HTMLDivElement>
}> = ({ mode, caption, color, title, onClick }) => {
    const size = mode.length > 50 ? "long" : mode.length > 35 ? "medium" : mode.length > 25 ? "short" : "";
    return (
        <div onClick={onClick} title={title} className={`thin_round_border status_icon_container_layout lower_opacity icon alarm-icon mode-icon noselect ${color ? `mode-icon-${color}` : "lowlight_gray"}`}>
            <div className={`mode-icon-name ${size}`}>{mode.replace(": ", ":\n")}</div>
            <div className="device-id">{caption}</div>
        </div>
    );
};

const EmailIcon: React.FC = () => {
    const { smtpProfile, smtpProfiles = [] } = useSelector((state: AppStateSlice) => state.appState.status);
    const lastPicked = useRef({ profile: "", time: -Infinity });

    const nextProfileHandler = function(e: React.MouseEvent<HTMLDivElement>) {
        //quick taps continue from the last pick, as the controller may not have reported it yet
        const isReplyPending = e.timeStamp - lastPicked.current.time < smtpProfileReplyMsec;
        const current = isReplyPending ? lastPicked.current.profile : smtpProfile ?? "";
        const next = smtpProfiles[(smtpProfiles.indexOf(current) + 1) % smtpProfiles.length];
        lastPicked.current = { profile: next, time: e.timeStamp };
        emitChangeSmtpProfileEvent(next);
    };

    return <ModeIcon mode={smtpProfile ?? ""} caption="E-mail" color={getSmtpColor(smtpProfile ?? "Off", smtpProfiles)}
        title="Tap to switch to the next e-mail profile" onClick={nextProfileHandler}/>;
};

const PingIcon: React.FC = () => {
    const { isOn, isLoud } = useSelector((state: AppStateSlice) => state.appState.localSound);
    const dispatch = useDispatch();

    //off, quiet, loud
    const nextSoundHandler = () => {
        dispatch(setLocalSound({ isOn: !isOn || !isLoud, isLoud: isOn && !isLoud }));
    };

    return <ModeIcon mode={`Local Ping\n${!isOn ? "Off" : isLoud ? "Loud" : "Quiet"}`} caption="Ping" color={!isOn ? undefined : isLoud ? "red" : "amber"}
        title="Tap to switch the sound this device makes during an alarm" onClick={nextSoundHandler}/>;
};

const IndicatorPanel: React.FC<{
    className?: string
}> = ({ className}) => {
    return (
        <Panel padding="10px 10px 0px 10px" gap="10px" rowGap="10px" hidebackground={true} className={className}>
             <SensorsPanel></SensorsPanel>
             <AlarmsPanel></AlarmsPanel>
        </Panel>
    );
};

export default IndicatorPanel;
