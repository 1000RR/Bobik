"use client";
import React from "react";
import Panel from "@components/Panel"
import { useSelector } from "react-redux";
import { AppStateSlice } from "./AppStateSlice";
import Button from "./Button";
import { emitChangeSmtpProfileEvent } from "@src/WebSocketService";

const SmtpProfileList: React.FC = () => {
    const { smtpProfile, smtpProfiles, smtpBatchSeconds, smtpError } = useSelector((state: AppStateSlice) => state.appState.status);

    return (
        <Panel flexDirection="column" alignItems="center" rowGap={"5px"} padding={"10px 5px 10px 5px"}>
            <Panel hidebackground flexDirection="row" alignItems="center" gap={"10px"} rowGap={"10px"} padding={"0px"}>
                {smtpProfiles?.map((name: string) => (
                    <Button key={name} onClick={() => emitChangeSmtpProfileEvent(name)} className={`${name === smtpProfile ? "alarm_button_enabled" : "alarm_button_disabled"} dimmable alarm_button smtp_profile_button`}>
                        {name}
                    </Button>
                ))}
                {!smtpProfiles && <div>Email alerts unavailable</div>}
            </Panel>
            {smtpProfiles && <div>Event collation period: {smtpBatchSeconds} sec</div>}
            {smtpError && <div>Email not working: {smtpError}</div>}
        </Panel>
    );
};

export default SmtpProfileList;
