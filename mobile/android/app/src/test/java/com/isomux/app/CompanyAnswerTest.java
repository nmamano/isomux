package com.isomux.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** The same cases as mobile/test/ios-company.swift. */
public class CompanyAnswerTest {

    private static final String END = "https://isomux.com/app/signed-in#";

    @Test
    public void onlyAMarkedSignInOpensTheTab() {
        assertEquals("app.1-_", CompanyAnswer.stateOf("https://login.example/authorize?a=b&state=app.1-_"));
        for (String address : new String[] {
            "https://login.example/authorize?state=1",
            "https://login.example/authorize?mystate=app.1",
            "https://login.example/authorize?state=app.1&state=app.2",
            "https://login.example/authorize#state=app.1",
            "http://login.example/authorize?state=app.1",
            "isomux://login.example/authorize?state=app.1",
            "https://login.example/",
        }) assertNull(address, CompanyAnswer.stateOf(address));
    }

    @Test
    public void readsAnAnswerAsItCame() {
        CompanyAnswer answer = CompanyAnswer.of(
            END + "office=https%3A%2F%2Foffice.example%3A8443&answer=code%3Da%252Fb%26state%3Dapp.1"
        );
        assertEquals("https://office.example:8443", answer.office());
        // The code keeps its own coding.
        assertEquals("code=a%2Fb&state=app.1", answer.query());
        assertEquals("app.1", answer.state());
        assertNull(CompanyAnswer.of(END + "office=o&answer=code%3Da").state());
        assertNull(CompanyAnswer.of(END + "office=o&answer=state%3Dapp.1%26state%3Dapp.2").state());
    }

    @Test
    public void takesNoOtherAddress() {
        for (String address : new String[] {
            "https://isomux.com/app/signed-in",
            END + "office=o",
            END + "answer=state%3Dapp.1",
            END + "office=o&office=p&answer=state%3Dapp.1",
            "https://isomux.com/app/signed-in?office=o&answer=state%3Dapp.1",
            "https://isomux.com/open#office=o&answer=state%3Dapp.1",
            "https://isomux.com.example/app/signed-in#office=o&answer=state%3Dapp.1",
            "http://isomux.com/app/signed-in#office=o&answer=state%3Dapp.1",
        }) assertNull(address, CompanyAnswer.of(address));
    }
}
