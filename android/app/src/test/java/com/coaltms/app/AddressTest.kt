package com.coaltms.app

import org.junit.Assert.assertEquals
import org.junit.Test

class AddressTest {
    private fun good(typed: String, url: String) = assertEquals(typed, Address.Good(url), Address.read(typed))

    @Test fun officeAddresses() {
        good("192.168.1.20", "http://192.168.1.20:4000")
        good(" 192.168.1.20:4000/ ", "http://192.168.1.20:4000")
        good("http://10.0.0.8:8080", "http://10.0.0.8:8080")
        good("http://172.20.3.4:80", "http://172.20.3.4")
        good("office-pc.local", "http://office-pc.local:4000")
        good("100.101.2.3", "http://100.101.2.3:4000")
    }

    @Test fun internetAddresses() {
        good("tms.example.com", "https://tms.example.com")
        good("HTTPS://TMS.Example.com/app.html#/x", "https://tms.example.com")
        good("tms.example.com:8443", "https://tms.example.com:8443")
        good("https://tms.example.com:443", "https://tms.example.com")
    }

    @Test fun refusesPlainHttpOnTheInternet() {
        for (typed in listOf("http://tms.example.com", "http://8.8.8.8:4000", "http://172.32.0.1", "http://192.168.1.20.example.com", "http://10.evil.com"))
            assertEquals(typed, Address.NeedsHttps, Address.read(typed))
    }

    @Test fun refusesNonsense() {
        for (typed in listOf("", "hello", "javascript:alert(1)", "file:///sdcard/x", "ftp://192.168.1.2", "https://user:pw@tms.example.com", "a b.com", "http://", "192.168.1.300:4000x"))
            assertEquals(typed, Address.NotAnAddress, Address.read(typed))
    }

    @Test fun originIgnoresPathAndStandardPort() {
        assertEquals("https://tms.example.com", Address.origin("https://tms.example.com:443/#/trips/1"))
        assertEquals("http://192.168.1.20:4000", Address.origin("http://192.168.1.20:4000/app.html"))
        assertEquals(null, Address.origin("tel:9000000000"))
        assertEquals(null, Address.origin(null))
    }
}
