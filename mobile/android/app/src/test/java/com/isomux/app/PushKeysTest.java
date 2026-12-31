package com.isomux.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPrivateKeySpec;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.junit.Test;

/** A message of the office itself comes in the phone test (mobile/test/android.ts). */
public class PushKeysTest {

    // RFC 8291, section 5 and appendix A.
    private static final PushKeys RFC = new PushKeys(
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
        "BTBZMqHH6r4Tts7J_aSIgg"
    );
    private static final String RFC_TEXT = "When I grow up, I want to be a watermelon";
    private static final String RFC_MESSAGE =
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
        "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
        "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";
    private static final int HEADER = 86;

    private static byte[] rfcMessage() {
        return PushKeys.bytes(RFC_MESSAGE);
    }

    @Test
    public void opensTheExampleOfTheStandard() throws Exception {
        assertEquals(RFC_TEXT, RFC.open(rfcMessage()));
    }

    /** Many keys: one number in 256 starts with a zero, which Java leaves out. */
    @Test
    public void opensMessagesForKeysThatItMade() throws Exception {
        PushKeys office = PushKeys.make();
        for (int i = 0; i < 1_000; i++) {
            PushKeys phone = PushKeys.make();
            assertEquals(65, PushKeys.bytes(phone.publicKey()).length);
            assertEquals(16, PushKeys.bytes(phone.secret()).length);
            assertEquals("Hola, 世界 " + i, phone.open(seal("Hola, 世界 " + i + "\2", office, phone)));
        }
    }

    @Test
    public void opensAMessageWithZerosAfterItsEnd() throws Exception {
        PushKeys phone = PushKeys.make();
        assertEquals("text", phone.open(seal("text\2\0\0\0", PushKeys.make(), phone)));
        assertEquals("", phone.open(seal("\2", PushKeys.make(), phone)));
    }

    @Test
    public void refusesAMessageThatIsNotForItsKeys() throws Exception {
        PushKeys other = PushKeys.make();
        refuses(other, rfcMessage());
        refuses(new PushKeys(RFC.publicKey(), RFC.privateKey(), other.secret()), rfcMessage());
    }

    @Test
    public void refusesABrokenMessage() throws Exception {
        // Each length, so that a cut one is never read past its end.
        for (int length = 0; length < rfcMessage().length; length++) refuses(RFC, Arrays.copyOf(rfcMessage(), length));
        for (int at = 0; at < rfcMessage().length; at++) {
            // The size of a record can be larger and still right.
            if (at >= 16 && at < 20) continue;
            byte[] changed = rfcMessage();
            changed[at] ^= 1;
            refuses(RFC, changed);
        }
    }

    @Test
    public void refusesWhatItCannotReadWhole() throws Exception {
        PushKeys office = PushKeys.make();
        PushKeys phone = PushKeys.make();
        // 1 says that another record comes.
        refuses(phone, seal("text\1", office, phone));
        refuses(phone, seal("text", office, phone));
        refuses(phone, seal("\0\0\0", office, phone));
        byte[] parts = seal("a text of two records\2", office, phone);
        ByteBuffer.wrap(parts).putInt(16, 20);
        refuses(phone, parts);
    }

    /** With a point beside the curve, a sender could learn the private key. */
    @Test
    public void refusesAPointThatIsNotOnTheCurve() {
        for (byte[] point : new byte[][] { new byte[64], filled(64, 1), filled(64, 0xff) }) {
            byte[] message = rfcMessage();
            System.arraycopy(point, 0, message, 22, 64);
            refuses(RFC, message);
        }
    }

    private static byte[] filled(int length, int value) {
        byte[] bytes = new byte[length];
        Arrays.fill(bytes, (byte) value);
        return bytes;
    }

    private static void refuses(PushKeys keys, byte[] message) {
        assertThrows(GeneralSecurityException.class, () -> keys.open(message));
    }

    /** What an office does (RFC 8291). padded: the text with its end. */
    private static byte[] seal(String padded, PushKeys office, PushKeys phone) throws Exception {
        AlgorithmParameters named = AlgorithmParameters.getInstance("EC");
        named.init(new ECGenParameterSpec("secp256r1"));
        ECParameterSpec curve = named.getParameterSpec(ECParameterSpec.class);
        byte[] to = PushKeys.bytes(phone.publicKey());
        byte[] from = PushKeys.bytes(office.publicKey());
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        KeyFactory keys = KeyFactory.getInstance("EC");
        BigInteger secret = new BigInteger(1, PushKeys.bytes(office.privateKey()));
        agreement.init(keys.generatePrivate(new ECPrivateKeySpec(secret, curve)));
        ECPoint point = new ECPoint(
            new BigInteger(1, Arrays.copyOfRange(to, 1, 33)),
            new BigInteger(1, Arrays.copyOfRange(to, 33, 65))
        );
        agreement.doPhase(keys.generatePublic(new ECPublicKeySpec(point, curve)), true);

        byte[] salt = filled(16, 7);
        byte[] first = mac(PushKeys.bytes(phone.secret()), agreement.generateSecret());
        byte[] shared = mac(first, ascii("WebPush: info\0"), to, from, new byte[] { 1 });
        byte[] second = mac(salt, shared);
        byte[] key = Arrays.copyOf(mac(second, ascii("Content-Encoding: aes128gcm\0"), new byte[] { 1 }), 16);
        byte[] nonce = Arrays.copyOf(mac(second, ascii("Content-Encoding: nonce\0"), new byte[] { 1 }), 12);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        byte[] closed = cipher.doFinal(padded.getBytes("UTF-8"));
        return ByteBuffer.allocate(HEADER + closed.length)
            .put(salt)
            .putInt(4096)
            .put((byte) 65)
            .put(from)
            .put(closed)
            .array();
    }

    private static byte[] ascii(String text) {
        return text.getBytes(java.nio.charset.StandardCharsets.US_ASCII);
    }

    private static byte[] mac(byte[] key, byte[]... parts) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        for (byte[] part : parts) mac.update(part);
        return mac.doFinal();
    }
}
