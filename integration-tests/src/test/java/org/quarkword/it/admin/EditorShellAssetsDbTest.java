package org.quarkword.it.admin;

import static org.assertj.core.api.Assertions.assertThat;

import com.microsoft.playwright.BrowserContext;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.options.AriaRole;
import io.quarkus.test.common.http.TestHTTPResource;
import io.quarkus.test.junit.QuarkusTest;
import java.net.URL;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The editor shell's handling of the editor route's theme assets, its exported functions run in a real browser
 * (Chromium headless) on the sign-in page: the route's canvas elements placed among the shell's core sheets as
 * WordPress's edit screen places them (php runs of the edit screen: the block styles' inline CSS after the block
 * library's sheet, the block library's theme sheet before the editor's block sheet for a theme without editor style
 * files and after it otherwise, the font elements last, no classic sheet for a theme with a {@code theme.json}), and
 * the route's block style registrations passed to {@code wp.blocks.registerBlockStyle} as objects.
 */
@QuarkusTest
class EditorShellAssetsDbTest {

    static Browsers browsers;

    @TestHTTPResource("/")
    URL root;

    @BeforeAll
    static void launch() {
        browsers = Browsers.launch();
    }

    @AfterAll
    static void close() {
        if (browsers != null) {
            browsers.close();
        }
    }

    @BeforeEach
    void base() {
        browsers.base(root);
    }

    /** The shell's sheets, as the page names them, and the route's three kinds of elements. */
    static final String SHEETS = "const L = (h) => ({handle: h, html: `<link rel='stylesheet' id='${h}-css'"
            + " href='/${h}.css' media='all' />`});"
            + " const links = ['wp-theme', 'wp-block-library', 'wp-block-editor-content', 'wp-edit-blocks',"
            + "   'classic-theme-styles'].map(L);"
            + " const route = '<style id=\"wp-block-library-inline-css\">\\n.is-style-qw-bad{x:1}\\\\3c\\\\2fSTYLE>"
            + "<script>alert(4)</script>\\n/*# sourceURL=wp-block-library-inline-css */\\n</style>\\n'"
            + "   + \"<link rel='stylesheet' id='wp-block-library-theme-css' href='/theme.min.css' media='all' />\\n\""
            + "   + '<style class=\"wp-fonts-local\">\\n@font-face{font-family:\"Qw\";}\\n</style>\\n';";

    static final String INLINE = "<style id=\"wp-block-library-inline-css\">\n.is-style-qw-bad{x:1}\\3c\\2fSTYLE>"
            + "<script>alert(4)</script>\n/*# sourceURL=wp-block-library-inline-css */\n</style>\n";

    static final String THEME_SHEET =
            "<link rel='stylesheet' id='wp-block-library-theme-css' href='/theme.min.css' media='all' />\n";

    static final String FONTS = "<style class=\"wp-fonts-local\">\n@font-face{font-family:\"Qw\";}\n</style>\n";

    static String link(String handle) {
        return "<link rel='stylesheet' id='" + handle + "-css' href='/" + handle + ".css' media='all' />\n";
    }

    @Test
    void theRoutesCanvasElementsTakeWordPresssPlaces() {
        try (BrowserContext context = browsers.context("anonymous")) {
            Page page = signInPage(context);
            Object elements = page.evaluate("async () => {"
                    + " const boot = await import(new URL('quarkword-admin/editor/bootstrap.js', document.baseURI));"
                    + SHEETS
                    + " return boot.routeStyleElements(route).map(e => e.id); }");
            assertThat(elements)
                    .asInstanceOf(org.assertj.core.api.InstanceOfAssertFactories.LIST)
                    .containsExactly("wp-block-library-inline-css", "wp-block-library-theme-css", "wp-fonts-local");

            // a block theme without editor style files: the theme sheet before the editor's block sheet, which
            // depends on it; no classic sheet
            Object block = page.evaluate("async () => {"
                    + " const boot = await import(new URL('quarkword-admin/editor/bootstrap.js', document.baseURI));"
                    + SHEETS
                    + " return boot.placeIframeStyles(links, boot.routeStyleElements(route),"
                    + "   {themeJson: true, editorStyleFiles: false}); }");
            assertThat(block)
                    .isEqualTo(link("wp-theme")
                            + link("wp-block-library")
                            + INLINE
                            + link("wp-block-editor-content")
                            + THEME_SHEET
                            + link("wp-edit-blocks")
                            + FONTS);

            // a classic theme with an editor style file: the theme sheet after the editor's block sheet, before the
            // classic sheet
            Object classic = page.evaluate("async () => {"
                    + " const boot = await import(new URL('quarkword-admin/editor/bootstrap.js', document.baseURI));"
                    + SHEETS
                    + " return boot.placeIframeStyles(links, boot.routeStyleElements(route),"
                    + "   {themeJson: false, editorStyleFiles: true}); }");
            assertThat(classic)
                    .isEqualTo(link("wp-theme")
                            + link("wp-block-library")
                            + INLINE
                            + link("wp-block-editor-content")
                            + link("wp-edit-blocks")
                            + THEME_SHEET
                            + link("classic-theme-styles")
                            + FONTS);

            // nothing from the route: the shell's sheets alone
            Object none = page.evaluate("async () => {"
                    + " const boot = await import(new URL('quarkword-admin/editor/bootstrap.js', document.baseURI));"
                    + SHEETS
                    + " return boot.placeIframeStyles(links, boot.routeStyleElements(''),"
                    + "   {themeJson: false, editorStyleFiles: false}); }");
            assertThat(none)
                    .isEqualTo(link("wp-theme")
                            + link("wp-block-library")
                            + link("wp-block-editor-content")
                            + link("wp-edit-blocks")
                            + link("classic-theme-styles"));
        }
    }

    @Test
    void theRoutesBlockStylesAreRegisteredAsObjects() {
        try (BrowserContext context = browsers.context("anonymous")) {
            Page page = signInPage(context);
            Object calls = page.evaluate("async () => {"
                    + " const boot = await import(new URL('quarkword-admin/editor/bootstrap.js', document.baseURI));"
                    + " const calls = [];"
                    + " const blocks = {registerBlockStyle: (block, style) => calls.push([block, style])};"
                    + " boot.registerBlockStyles(blocks, [{block: 'core/list', style: {name: 'qwrest-check',"
                    + "   label: 'Check'}}, {block: 'core/quote', style: {name: 'bad', label: 'Bad </script><b>'}},"
                    + "   {block: 1, style: {name: 'x'}}, null, {block: 'core/group', style: ['card']},"
                    + "   {block: 'core/group', style: 'card'}]);"
                    + " boot.registerBlockStyles(blocks, null);"
                    + " boot.registerBlockStyles(blocks, {block: 'core/list'});"
                    + " return JSON.stringify(calls); }");
            assertThat(calls)
                    .isEqualTo("[[\"core/list\",{\"name\":\"qwrest-check\",\"label\":\"Check\"}],"
                            + "[\"core/quote\",{\"name\":\"bad\",\"label\":\"Bad </script><b>\"}]]");
        }
    }

    /** The admin's sign-in page, whose base URI the shell's modules are imported from. */
    private Page signInPage(BrowserContext context) {
        Page page = context.newPage();
        page.navigate(browsers.adminUrl("/"));
        page.getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("Log in with QuarkWord"))
                .waitFor();
        return page;
    }
}
