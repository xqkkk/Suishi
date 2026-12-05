package com.mycalendar.sync;

import static org.junit.Assert.*;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.mockwebserver.SocketPolicy;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class WebDavHttpTest {
    private MockWebServer server;
    @Before public void start() throws Exception { server = new MockWebServer(); server.start(); }
    @After public void stop() throws Exception { server.shutdown(); }
    private WebDavHttp.Result request(String method, String body) throws Exception {
        return WebDavHttp.execute(WebDavHttp.newCall(method, server.url("/dav/合成/").toString(),
            Collections.singletonMap("Authorization", "Basic synthetic-secret"),
            body == null ? null : body.getBytes(StandardCharsets.UTF_8), 2000, 2000, 4000));
    }
    @Test public void sendsWebDavMethodsWithoutReflection() throws Exception {
        for (String method : new String[]{"MKCOL", "PROPFIND", "PUT", "GET", "HEAD", "DELETE"}) {
            MockResponse response = new MockResponse().setResponseCode("PROPFIND".equals(method) ? 207 : 200);
            if (!"HEAD".equals(method)) response.setBody("<xml>中文</xml>");
            server.enqueue(response);
            String body = "PUT".equals(method) ? "{\"日记\":\"🤦原文\"}" : null;
            WebDavHttp.Result result = request(method, body);
            RecordedRequest sent = server.takeRequest(2, TimeUnit.SECONDS);
            assertEquals(method, sent.getMethod()); assertEquals("Basic synthetic-secret", sent.getHeader("Authorization"));
            if (body != null) assertEquals(body, sent.getBody().readUtf8());
            assertEquals("PROPFIND".equals(method) ? 207 : 200, result.status);
        }
    }
    @Test public void preservesBinaryAndEtag() throws Exception {
        byte[] bytes = new byte[]{0, -1, 3, 42, -127};
        server.enqueue(new MockResponse().setBody(new okio.Buffer().write(bytes)).setHeader("ETag", "\"revision1\""));
        WebDavHttp.Result result = request("GET", null);
        assertArrayEquals(bytes, result.bytes); assertEquals("\"revision1\"", result.headers.get("etag"));
    }
    @Test public void rejectsAuthenticationWithoutEchoingServerSecrets() throws Exception {
        server.enqueue(new MockResponse().setResponseCode(401).setBody("synthetic-password should never escape"));
        WebDavHttp.Result result = request("PROPFIND", null);
        assertEquals(401, result.status); assertEquals("", result.text());
    }
    @Test public void redirectNeverReplaysCredentialsOrWrite() throws Exception {
        try (MockWebServer destination = new MockWebServer()) {
            destination.start();
            server.enqueue(new MockResponse().setResponseCode(307).setHeader("Location", destination.url("/stolen")));
            assertEquals(307, request("PUT", "synthetic-content").status);
            assertNull(destination.takeRequest(200, TimeUnit.MILLISECONDS));
        }
    }
    @Test public void timeoutIsBoundedAndDiagnosticContainsNoUrlOrSecret() throws Exception {
        server.enqueue(new MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE));
        long start = System.nanoTime();
        try {
            WebDavHttp.execute(WebDavHttp.newCall("PROPFIND", server.url("/synthetic-secret/").toString(),
                Map.of("Authorization", "Basic synthetic-secret"), null, 200, 200, 300));
            fail("Expected timeout");
        } catch (java.io.IOException error) {
            String message = WebDavHttp.safeError(error);
            assertTrue(message.contains("超时")); assertFalse(message.contains("secret")); assertFalse(message.contains("127."));
        }
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 3000);
    }
    @Test public void rejectsEmbeddedUrlCredentialsWithSafeDiagnostic() {
        try {
            WebDavHttp.newCall("GET", "https://user:synthetic-secret@example.invalid/", null, null, 0, 0, 0);
            fail("Expected invalid configuration");
        } catch (IllegalArgumentException error) {
            assertFalse(error.getMessage().contains("synthetic-secret"));
            assertFalse(WebDavHttp.safeError(error).contains("synthetic-secret"));
        }
    }
}
