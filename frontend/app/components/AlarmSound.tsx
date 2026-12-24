"use client";
import React, { useEffect, useRef } from "react";
import { useSelector } from "react-redux";
import AlarmAudio, { AlarmAudioRef } from "@components/AlarmAudio";
import { AppStateSlice } from "@components/AppStateSlice";

//The sound this device makes during an alarm. Must stay rendered when the connection drops: browsers that only allow
//sound after a tap would block a new player until the next one
const AlarmSound: React.FC<{
    isAlarm: boolean
}> = ({ isAlarm }) => {
    const { isOn, isLoud } = useSelector((state: AppStateSlice) => state.appState.localSound);
    const audioRef = useRef<AlarmAudioRef>(null);

    //a tap changed the setting, and this still runs as part of that tap
    useEffect(() => {
        if (isOn) {
            audioRef.current?.unlock();
        }
    }, [isOn, isLoud]);

    useEffect(() => {
        if (isAlarm && isOn) {
            audioRef.current?.play().catch(console.error);
        }
        return () => audioRef.current?.stop();
    }, [isAlarm, isOn, isLoud]);

    return <AlarmAudio srcDataUri={isLoud ? '/alarm-loud.mp3' : '/alarm-beep-short.mp3'} ref={audioRef} loop={true} volume={1.0} />;
};

export default AlarmSound;
