package com.kaic.expensetracker.service;

import java.util.regex.Pattern;

/**
 * Reads an H2 backup script statement by statement, so a restore only runs what rebuilds data. Statements are split like
 * H2 does (texts, quoted names and comments are skipped), so it does not matter how the commands are laid out in lines,
 * and a transaction called "create alias" is just text.
 */
final class BackupScript {

    private static final Pattern FORBIDDEN = Pattern.compile(
            "^(create (or replace )?(force )?(alias|trigger|aggregate|linked table)|call |runscript|script |shutdown|set (trace|file_lock))"
                    + "|\\b(csvwrite|csvread|file_read|file_write|link_schema)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern USER = Pattern.compile("^(create|alter|drop) user\\b", Pattern.CASE_INSENSITIVE);
    /** H2 itself writes these two helpers when a long text (such as the copy "Limpar tudo" leaves in the trash) is in the data. */
    private static final Pattern LOB_HELPER = Pattern.compile(
            "CREATE ALIAS IF NOT EXISTS SYSTEM_COMBINE_(CLOB FOR 'org\\.h2\\.command\\.dml\\.ScriptCommand\\.combineClob"
                    + "|BLOB FOR 'org\\.h2\\.command\\.dml\\.ScriptCommand\\.combineBlob)'");

    /** The script has a command that is not allowed, or a text that never ends. */
    static final class NotAllowed extends Exception {
    }

    private BackupScript() {
    }

    /** The script without the statements about users (they could lock the app out). */
    static String clean(String script) throws NotAllowed {
        StringBuilder out = new StringBuilder(script.length());
        StringBuilder bare = new StringBuilder(); // the statement without comments and with every text emptied
        int start = 0;
        int i = 0;
        int n = script.length();
        while (i < n) {
            char c = script.charAt(i);
            if (c == ';') {
                keep(script.substring(start, i + 1), bare, out);
                start = ++i;
            } else if (c == '\'' || c == '"') {
                i = after(script, String.valueOf(c), i + 1); // a doubled quote just opens another piece
                bare.append(c == '"' ? "\"\"" : "''");
            } else if (script.startsWith("$$", i)) {
                i = after(script, "$$", i + 2);
                bare.append("''");
            } else if (script.startsWith("--", i) || script.startsWith("//", i)) {
                while (i < n && script.charAt(i) != '\n' && script.charAt(i) != '\r') i++;
                bare.append(' ');
            } else if (script.startsWith("/*", i)) {
                i = after(script, "*/", i + 2);
                bare.append(' ');
            } else {
                bare.append(c);
                i++;
            }
        }
        keep(script.substring(start), bare, out);
        return out.toString();
    }

    private static int after(String script, String end, int from) throws NotAllowed {
        int at = script.indexOf(end, from);
        if (at < 0) throw new NotAllowed();
        return at + end.length();
    }

    private static void keep(String statement, StringBuilder bare, StringBuilder out) throws NotAllowed {
        String text = bare.toString().replaceAll("\\s+", " ").trim();
        bare.setLength(0);
        if (USER.matcher(text).find()) return;
        String exact = statement.endsWith(";") ? statement.substring(0, statement.length() - 1).trim() : statement.trim();
        if (FORBIDDEN.matcher(text).find() && !LOB_HELPER.matcher(exact).matches()) throw new NotAllowed();
        out.append(statement);
    }
}
