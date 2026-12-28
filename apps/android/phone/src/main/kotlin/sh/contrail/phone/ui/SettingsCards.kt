package sh.contrail.phone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import sh.contrail.engine.sending.SendView

@Composable
private fun Head(title: String, body: String = "") = Column(Modifier.padding(start = MARGIN, end = MARGIN, top = 24.dp, bottom = 20.dp)) {
    Title(title)
    if (body.isNotEmpty()) {
        Spacer(Modifier.height(8.dp))
        Body(body)
    }
}

@Composable
internal fun SettingsCard(view: SendView, around: Around, hands: Hands, onPage: (Page) -> Unit) {
    Head("Settings")
    val known = view.displays.count { it.known }
    for ((name, value, page) in listOf(
        Triple("Name", view.me, Page.NAME),
        Triple("Server", view.site.ifEmpty { "None" }, Page.SERVER),
        Triple("Known displays", known.toString(), Page.DISPLAYS),
    )) {
        Hair()
        Line(name, value = value) { onPage(page) }
    }
    Hair()
    Line("Use this ${around.device} as a display") { hands.beDisplay() }
    Hair()
    Line("About Contrail") { onPage(Page.ABOUT) }
}

@Composable
private fun OneField(title: String, body: String, label: String, before: String, hint: String, options: KeyboardOptions, mono: Boolean, onSave: (String) -> String?) {
    val state = rememberTextFieldState(before)
    var problem by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    fun save() {
        problem = onSave(state.text.toString().trim())
    }
    val paper = LocalPaper.current
    Head(title, body)
    Column(Modifier.padding(horizontal = MARGIN)) {
        Field(state, label, Modifier.focusRequester(focus), hint, if (mono) Kinds.address(paper.text) else Kinds.row(paper.text), options, problem != null, ::save)
        problem?.let { Body(it, Modifier.padding(top = 12.dp), Kinds.body(paper.problem)) }
    }
    Column(Modifier.padding(start = MARGIN, end = MARGIN, top = 18.dp, bottom = MARGIN)) { BigButton("Save", onClick = ::save) }
}

@Composable
internal fun NameCard(view: SendView, around: Around, hands: Hands, onPage: (Page) -> Unit) = OneField(
    "Name", "What displays call this ${around.device}, for example when they ask whether it may share.", "Name", view.me, "", KeyboardOptions(KeyboardCapitalization.Words, imeAction = ImeAction.Done), mono = false,
) { name ->
    if (name.isEmpty()) {
        "It needs a name."
    } else {
        hands.name(name.take(40))
        onPage(Page.SETTINGS)
        null
    }
}

@Composable
internal fun ServerCard(relay: String, hands: Hands, onPage: (Page) -> Unit) = OneField(
    "Server", "The site that displays show next to their code. Leave it as it is unless you run a server of your own. Without one, only displays on this network are found.", "Address of the server",
    relay, "contrail.sh", KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, KeyboardType.Uri, ImeAction.Done), mono = true,
) { address -> hands.server(address).also { if (it == null) onPage(Page.SETTINGS) } }

@Composable
internal fun DisplaysCard(view: SendView, hands: Hands) {
    val known = view.displays.filter { it.known }
    Head("Known displays", if (known.isEmpty()) "There are none yet. A display that has let you in once is listed here." else "They let you in without a code. One that you remove asks again.")
    val paper = LocalPaper.current
    for (display in known) {
        Hair()
        Row(Modifier.fillMaxWidth().heightIn(min = 58.dp).padding(start = MARGIN, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            BasicText(display.name ?: "A display without a name", Modifier.weight(1f), style = Kinds.row(paper.text), maxLines = 2)
            IconButton(Icon.CLOSE, "Remove ${display.name ?: "this display"}", paper.soft, size = 46.dp) { hands.forget(display.id) }
        }
    }
}

@Composable
internal fun AboutCard(version: String) {
    val resources = LocalResources.current
    var open by remember { mutableStateOf(false) }
    val notices = remember(open) { if (open) resources.openRawResource(sh.contrail.shared.R.raw.licences).bufferedReader().use { it.readText() }.split("\n\n") else emptyList() }
    Head("Contrail $version".trim(), "Open source, under the Apache License 2.0. No accounts, no trackers and no ads.")
    if (!open) {
        Column(Modifier.padding(start = MARGIN, end = MARGIN, bottom = MARGIN)) { SecondButton("Licences of what is in it") { open = true } }
    } else {
        Hair()
        val style = Kinds.small(LocalPaper.current.soft)
        Column(Modifier.padding(MARGIN), Arrangement.spacedBy(10.dp)) { for (part in notices) Body(part.trim(), style = style) }
    }
}
