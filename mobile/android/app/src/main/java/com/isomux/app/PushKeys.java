package com.isomux.app;

import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.SecureRandom;
import java.security.interfaces.ECPrivateKey;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPrivateKeySpec;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * The keys of one registration for notifications, and the way to open a message
 * for them (RFC 8291, aes128gcm). All three are base64url: the public point (65
 * bytes), the private number (32 bytes) and the secret (16 bytes).
 * Only java and javax, so that a test on the computer can run it.
 */
record PushKeys(String publicKey, String privateKey, String secret) {

    private static final int SALT = 16;
    private static final int POINT = 65;
    /** The salt, the record size (4 bytes), the length of the key (1 byte), the key. */
    private static final int HEADER = SALT + 4 + 1 + POINT;
    private static final int TAG = 16;
    /** One record of the office, the most that a push service takes. */
    private static final int MOST = 4_096;

    static PushKeys make() throws GeneralSecurityException {
        KeyPairGenerator maker = KeyPairGenerator.getInstance("EC");
        maker.initialize(new ECGenParameterSpec("secp256r1"));
        KeyPair pair = maker.generateKeyPair();
        ECPoint point = ((ECPublicKey) pair.getPublic()).getW();
        byte[] open = join(new byte[] { 4 }, fixed(point.getAffineX()), fixed(point.getAffineY()));
        byte[] secret = new byte[16];
        new SecureRandom().nextBytes(secret);
        return new PushKeys(text(open), text(fixed(((ECPrivateKey) pair.getPrivate()).getS())), text(secret));
    }

    /** The text of a message, or a GeneralSecurityException when it is not for these keys. */
    String open(byte[] message) throws GeneralSecurityException {
        // The office sends one record, and its key is always a full point.
        if (message == null || message.length > MOST) throw new GeneralSecurityException("no message");
        if (message.length < HEADER + 1 + TAG || message[SALT + 4] != POINT) throw new GeneralSecurityException("not a message");
        int recordSize = ByteBuffer.wrap(message, SALT, 4).getInt();
        if (recordSize < message.length - HEADER) throw new GeneralSecurityException("more than one record");
        byte[] salt = Arrays.copyOf(message, SALT);
        byte[] sender = Arrays.copyOfRange(message, HEADER - POINT, HEADER);

        byte[] info = join(ascii("WebPush: info\0"), bytes(publicKey), sender);
        byte[] shared = derive(bytes(secret), agree(sender), info, 32);
        byte[] key = derive(salt, shared, ascii("Content-Encoding: aes128gcm\0"), 16);
        byte[] nonce = derive(salt, shared, ascii("Content-Encoding: nonce\0"), 12);

        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(TAG * 8, nonce));
        byte[] padded = cipher.doFinal(message, HEADER, message.length - HEADER);
        // The text, a 2 for the last record, and zeros.
        int end = padded.length - 1;
        while (end >= 0 && padded[end] == 0) end--;
        if (end < 0 || padded[end] != 2) throw new GeneralSecurityException("no end");
        return new String(padded, 0, end, StandardCharsets.UTF_8);
    }

    private byte[] agree(byte[] sender) throws GeneralSecurityException {
        if (sender[0] != 4) throw new GeneralSecurityException("not a point");
        AlgorithmParameters named = AlgorithmParameters.getInstance("EC");
        named.init(new ECGenParameterSpec("secp256r1"));
        ECParameterSpec curve = named.getParameterSpec(ECParameterSpec.class);
        ECPoint point = new ECPoint(
            new BigInteger(1, Arrays.copyOfRange(sender, 1, 33)),
            new BigInteger(1, Arrays.copyOfRange(sender, 33, POINT))
        );
        KeyFactory keys = KeyFactory.getInstance("EC");
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(keys.generatePrivate(new ECPrivateKeySpec(new BigInteger(1, bytes(privateKey)), curve)));
        // It refuses a point that is not on the curve.
        agreement.doPhase(keys.generatePublic(new ECPublicKeySpec(point, curve)), true);
        return agreement.generateSecret();
    }

    /** HKDF with SHA-256 (RFC 5869), for at most 32 bytes. */
    private static byte[] derive(byte[] salt, byte[] input, byte[] info, int length) throws GeneralSecurityException {
        return Arrays.copyOf(mac(mac(salt, input), join(info, new byte[] { 1 })), length);
    }

    private static byte[] mac(byte[] key, byte[] data) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(data);
    }

    /** 32 bytes: BigInteger drops zeros at the start, and adds one for the sign. */
    private static byte[] fixed(BigInteger number) {
        byte[] given = number.toByteArray();
        byte[] out = new byte[32];
        int length = Math.min(given.length, 32);
        System.arraycopy(given, given.length - length, out, 32 - length, length);
        return out;
    }

    private static byte[] join(byte[]... parts) {
        int length = 0;
        for (byte[] part : parts) length += part.length;
        ByteBuffer out = ByteBuffer.allocate(length);
        for (byte[] part : parts) out.put(part);
        return out.array();
    }

    private static byte[] ascii(String text) {
        return text.getBytes(StandardCharsets.US_ASCII);
    }

    static String text(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static byte[] bytes(String text) {
        return Base64.getUrlDecoder().decode(text);
    }
}
