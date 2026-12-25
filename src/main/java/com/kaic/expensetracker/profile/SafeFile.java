package com.kaic.expensetracker.profile;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/** Writes a small settings file so that it is always whole: if the computer stops half way, the old content is still there. */
public final class SafeFile {

    private SafeFile() {
    }

    public static void write(Path file, String content) throws IOException {
        Files.createDirectories(file.getParent());
        Path temp = file.resolveSibling(file.getFileName() + ".tmp");
        Files.writeString(temp, content, StandardCharsets.UTF_8);
        try {
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) { // for example held for an instant by an antivirus
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
        }
    }
}
