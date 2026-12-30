# Decisions

One line of reasoning each. Newest section last. "Changed" marks something that differs from the first version of `ARCHITECTURE.md`.

## Protocol

- **Two layers of messages.** The envelope the relay sees has only generic types (`hs.1`, `msg`), and the real message type is inside the encryption, because a visible `media.load` would tell the relay what people do.
- **Changed: envelopes also carry `ch`, a channel ID.** Two browser tabs share one identity, and without it neither side could tell their conversations apart.
- **Changed: the socket is `/v1/ws?room=<receiver ID>`.** Cloudflare has to pick the receiver's Durable Object before it accepts a socket, and one room per receiver also stops senders from messaging strangers.
- **Device IDs are 20 characters (100 bits).** Short enough for a QR code, long enough that nobody can make a second key with the same ID.
- **Noise with SHA-256, not BLAKE2s.** Every platform has SHA-256 built in, Roku included.
- **`XXpsk0`, not `XXpsk3`.** A wrong code fails on the first message, so the receiver can count guesses and drop the channel at once.
- **CPace (draft 21), not SPAKE2.** It takes the channel ID and both device IDs as inputs, has official test vectors, and is in its final review to become an RFC. The revision is pinned because older ones give other results.
- **We implement CPace on `curve25519-dalek`.** The best known crate follows a 2020 draft and cannot talk to anything current. It is about 60 lines and checked against the official vectors.
- **Typed codes are 2 + 4 characters, 27 symbols.** Six characters on a self-hosted relay. The public half grows to 3 or 4 on a big relay, and the secret half stays at 4 because 3 would give an attacker 1 in 200 a day.
- **The receiver counts wrong guesses, not the relay.** The relay is the one party the code must be safe from.
- **Wrong guesses slow down for good after 100 in a row.** Changing the code must not reset the count (NIST SP 800-63B says the same).
- **A refused sender changes the whole code.** Otherwise one photo of the QR code gives endless prompts and endless tries at the approval number.
- **Changed: approval has a second form, a number typed on the sender.** Most displays on a Pi have nothing to press "Allow" with, and the default policy has to work out of the box.
- **Guests keep their keys for as long as the grant lasts.** Without that, a guest whose phone locks could not pause their own video.
- **Changed: codes also rotate every 60 minutes**, not only after a session, because a door display may go days without a cast.
- **No floats in the protocol.** Milliseconds and 0 to 100 are enough, and deterministic CBOR stays simple on every platform.
- **`media.load` is answered on acceptance.** Waiting for the media would make slow streams look like failures at the 10 second limit.
- **`status` leaves out the media URL, and the poster for everyone but the owner.** Both can hold private tokens.
- **Replacing a cast names the cast to replace.** Two people who both agreed to replace Alice should not replace each other.
- **The receiver's local API and its direct socket share port 27272.** One port to open and to find. It is unassigned at IANA.
- **A sender can finish the handshake and say hello later.** Opening a link would otherwise put a prompt on the display before anyone has pressed a button, and the prompt would time out and burn the code.
- **A repaired mirror may use a new peer connection.** Browsers and GStreamer both recover more reliably with a fresh one than with an ICE restart, and to people it looks the same.
- **Relays say how long their codes are (`codeLength`).** Then a typed code connects by itself, without wasting a guess on half a code.

## Core

- **The engines have no I/O.** The same code runs in a browser tab, on a phone and in a test that skips a week in a millisecond.
- **Keys in every CBOR map are text.** A review showed that one frame of 60 KB with other keys could hold up a relay for 0.4 seconds, because of the search for duplicates.
- **A connection that nobody has used dies 10 minutes after its code.** Without a limit, one photo of the QR code was good for ever, and for two more tries at the approval number after every change of the code.
- **Requests that only set a state are sent again after a lost connection.** Someone who presses Pause on a laptop that has just woken up expects it to work.
- **`rename` changes the name in the middle of a link.** People change it on the page that has just connected, and a typed code cannot be used for a second connection. Without it the page and the display named two devices in the very question that is meant to be compared.
- **A goodbye because the receiver is switched off is an event, and the link goes on trying.** The person should read that it was switched off and not that the connection is being mended, and a receiver that only restarts is back by itself.
- **Swift and Kotlin have `isSwitchedOff()` in place of that event.** Another kind of event would stop every app that lists them all from compiling.
- **A first contact gives up 5 seconds after the relay has said that the receiver is not there, not 10.** Somebody has just typed a code and is watching. A receiver that restarts is back by then.
- **A device in a hurry drops an attempt that has heard nothing for two seconds.** One that began while the router was off ran to its end first, and the back-off after it, so the display was back half a minute after the network.
- **A new media connection has 30 seconds to come up, the second as much as the first, and the session in the receiver's own answer (`o=`) says whether it is new.** A mirror whose sender was gone after its second offer stayed on the display for ever as playing. A player that only renews the connection it has reports nothing, because nothing went down. The fingerprint does not tell the two apart: GStreamer has one key for all its connections.
- **Once a player reports its connection, only that says whether the sender is there.** A film plays on from what has been read ahead, and each word that it plays gave a sender that was gone another 15 seconds.
- **A receiver says `hello` again when it is renamed.** Pages that were open went on showing the old name, in the very sentences that say where something is.
- **`ring`, not `aws-lc-rs`, for TLS.** It builds for a Raspberry Pi without cmake or a C++ compiler.
- **The Swift and Kotlin bindings leave sockets to the app.** URLSession and OkHttp know the platform's certificates, proxies and permission for the local network. A Rust client would have to learn all of it, badly.
- **UniFFI, although it is MPL-2.0.** It binds only its own files, and writing two bindings by hand would be the bigger risk. Apps have to name it in their list of licences.
- **The conformance suite has its own implementation, in TypeScript.** Tests that share code with the thing they test share its mistakes. It found two bugs in the core in its first run.
- **A display that was heard over IPv6 first is asked for its address again.** What is said over IPv6 holds only addresses of IPv6, often one that means nothing without an interface and has no place in a URL. The library that listens is content with it, and every connection then went through the relay.

## Relay

- **Relay tokens are signed, not stored.** Any Cloudflare worker can check one without waking the room.
- **`ping` and `pong` are text frames.** Cloudflare answers those without waking a hibernating room.
- **Lower and upper bounds for every rate limit.** "Rate limited" without numbers can't be tested, and a strict relay would break mirroring for a whole school behind one address.
- **coturn 4.19.2, not the distribution's 4.6.** Bugs that let clients around the address deny list were fixed as late as 4.16.
- **The self-hosted relay makes its own certificate.** Browsers share a screen only from an https page, and a home has no domain. People see one warning, the first time.
- **Receivers get five times the message rate of senders.** One volume change in a full room is 60 envelopes from the receiver.

## Receiver

- **Rust, GTK 4 and GStreamer.** One program can put the owner's page, the video and our own UI in one window, and use the hardware decoder of a Raspberry Pi.
- **Our UI is a web page on every stage.** Three home screens with this much typography would be three times the work in GTK, and the settings page shares its parts.
- **Everything passes through black.** Video can be put in place or taken away behind it without a flash, on hardware that can't fade video.
- **The next cast waits for black too, even when its picture is there first, and the window keeps the pictures of two casts apart.** The end of the old cast used to wipe the picture of the new one, and the display stayed black while everybody said that it was playing. Now the last picture stays until the page covers it, and nothing is ever taken away but by whoever brought it.
- **Where the processor does the work of a graphics card, pictures go to the window without OpenGL.** GTK then waits behind all that OpenGL still has to do for them, and the window stayed black for up to nine seconds while everybody said that the film was playing. Without it a film is seen within a second or so. `CONTRAIL_ALWAYS_GL` takes the way of a graphics card all the same, for a test: none of the computers that run them has one.
- **One test looks at the glass.** `e2e/src/window.ts` reads the colours of the real window in Xvfb, because everything else reads what comes out of the decoder and saw nothing wrong.
- **labwc for the kiosk, not cage.** The small code and the prompt lie over the owner's page, which takes layer-shell, and cage does not have it.
- **The kiosk's video is a layer-shell surface, not a window.** A browser that restarts would come up on top of a window for a moment.
- **On the kiosk the compositor turns what was filmed with an upright phone, and the processor does it before GStreamer 1.24.6.** The older sink named a part of the turned picture that is not there, which ended the connection to the display. Turning took the processor of a server 2 milliseconds a picture at 1080p. The compositor has the graphics card do it.
- **The kiosk asks for a page of the owner's itself before the browser does.** `cog` does not say when a page did not load, and shows a page of its own about it. Whatever the server says is good enough, a mistake of its own included, as on every other display. Until then the display has its own home screen, and says what is wrong.
- **The kiosk draws the prompt and the small code itself, in Rust.** A second web view for them would take another 150 MB.
- **The local port takes 24 connections from one device and 192 in all, and closes silent ones after 10 seconds.** One laptop with a thousand idle connections could otherwise switch the display off.
- **A device that does not take its answers is let go after 1,024 of them or 20 seconds, and one that says more than the display can read waits.** One laptop that wrote `ping` and never read a `pong` filled 1.3 GB in eight seconds, without a code.
- **The display looks at its clocks and its network every five seconds, and connects at once when it has slept.** Until something notices, it shows a code that may no longer work.
- **Five seconds after a cast the display gives back the memory that nothing uses.** The allocator kept what decoded pictures had been in: 1.5 GB after 55 casts, of which 370 MB were in use. A display stays on for months, often on a small computer.
- **A prompt takes no key in its first 0.7 seconds.** Someone may be pressing OK for something else at that moment.
- **An own page that does not load leaves the display its own home screen.** It was an empty white window with a code in its corner, and neither `status` nor the settings page said why. A page that has been there stays when a later load of it fails.
- **A display writes down which port it has, and the command line reads that.** The port of the settings may be another program's, or a new one that waits for the next start, and the command line sent this display's key to whoever answered there.
- **The key of a display fits in small letters and without its dashes.** People copy it from one screen to another behind dots, where nobody sees what is wrong.
- **Without WebKit's sandbox, only our own screens are shown.** Ubuntu blocks the sandbox for programs without a profile. Failing to start would lose people in the first minute, and showing other pages without it would be careless.
- **A certificate that a relay made itself is accepted when the relay is on a private address**, unless `relay_ca` is set. The relay sees nothing but sealed messages, and asking people to copy a certificate to a Raspberry Pi would cost more than it protects.
- **Still pictures go through GStreamer too.** One path for everything that covers the display.
- **The display reads from a photo itself how to turn it.** Phones store photos on their side and say so in the file, and whether GStreamer passes that on depends on the elements that it picks for the file: with 1.24 it does not, and portrait photos lay on their side.
- **The display asks for a fresh picture again for as long as whole ones arrive and nothing comes out of the decoder, and never while the answer to the last request may be on its way.** GStreamer asks once for each loss, and Chrome ignores a request that comes within 0.3 seconds of the last one it answered. Two losses close together froze a mirror for good. Asking every half second did the same on a slow link, where the answer takes longer than that to arrive: at 1.5 Mbit/s one picture a second was left. So the wait doubles each time, up to four seconds, has the time in it that an answer takes on this network, and starts again at the first picture. The display does not ask when a picture begins to arrive either, because that can be the answer.
- **A packet of the picture that is missing is waited for five seconds, and not at all when nothing came for three.** GStreamer counts the wait from when a picture began to arrive. At 600 kbit/s a whole one takes more than a second, so with half a second a lost packet was asked for and given up at the same moment, and another whole picture was ordered, which takes as long again and puts the browser's encoder into debt for seconds. Waiting costs nothing when nothing is lost, and the sound has a buffer of its own. Browsers forget after three seconds what they have sent, so after a longer gap a new picture is quicker.
- **The display says every 50 milliseconds what has come.** GStreamer says it when a picture is over. Chrome makes no picture while too much of what it sent is without an answer, so on a slow network each waited for the other for five to seven seconds, while the browser took the silence for a worse and worse network. It may also say 50 kbit/s in all, and not one word every quarter of a second.
- **A missing packet is asked for again when an answer could have come, and the display measures how long that is.** GStreamer repeated itself every 40 milliseconds. On a slow network each answer waits behind everything else that is on its way, and one packet came 26 times.
- **Pictures that are late are said to have come almost in time.** When they get a second late all at once, as they are behind a large one, GStreamer's jitter buffer sets its clock anew and throws away what is sent again of any picture before. The display then asked for the same packet for ever and dropped every answer. Nothing else goes by those times, as each picture is shown when it is there.
- **What comes out of the decoder is never called damaged for a request it has made.** GStreamer does that until the whole picture is there, and counts that one in. The first to be seen after a loss was the one behind it, which a slow network brings two seconds later. What is damaged does not get as far as the decoder anyway.
- **The first packets of a mirror are believed at once.** GStreamer has every new stream on probation, and threw away one of the first packets when the one before it was lost, after it had told the sender that it was there. Browsers forget what has arrived, so the display asked for it in vain until it gave up. Everything that gets this far is sealed for this connection, so there is nobody to be careful about.
- **A sender of a file that is quiet for two seconds is asked for the byte after the end of the file, and only no answer means that it is gone.** A photo that has been fetched and a film that is paused need nothing more, so silence alone threw both off the display after 19 seconds. Every sender could answer this question already, without reading anything.
- **A sender's files have one address for the whole cast, and what was asked for on a connection that is gone is asked for again on the next.** A film from a file ended as soon as its sender changed its network or its password for the TURN server, though the next connection was there. Without pictures or sound in it, a connection that ends is reported as down, and the engine's 15 seconds decide.
- **Libsoup is mended from outside while it is older than 3.6.6.** GStreamer fetches films with it and gives up requests from another thread, and in some moments of a request that took the whole display with it, on Ubuntu 24.04 and Debian 13. Seeking a few times in a row was enough, once in some hundred films. A library of our own would have to be kept safe by us, and another way to fetch films would have to learn all that this one knows. `soup.rs` says which moments, and falls away by itself with a newer libsoup.
- **Before GStreamer 1.24.9 a film is parsed where it is decoded, not where it comes from.** A film that is cut off after its head took the display with it every time, on Ubuntu 24.04.
- **A film is stopped from its beginning to its end, and in a thread that can be left behind.** GStreamer does it the other way round, and what still comes in then meets things that are gone. Before 1.24.9 a flush lets go of everything that is on its way. A newer decodebin3 can hold a stream where a flush waits for it, so there the source is only kept from giving more. Of some ten thousand streams that were stopped within their first moments one still ends the display, inside GStreamer. A display that loses a few megabytes to a film that hangs goes on, and one that waits for it is as good as dead.
- **A source gives nothing before everything behind it is ready.** GStreamer starts the source first, and what comes at once was lost: one small photo in some hundred never appeared.
- **A display without a sound card does not use OpenAL.** GStreamer takes it when nothing else is there, and the clock of a film then goes by leaps of nine seconds.
- **`contrail-receiver` drives the core with its own sockets.** It has one loop for the player, the display and the protocol, and the core's `net` driver would be a second one.
- **A display knows no place until its owner names one.** Guessing it from the network address would mean asking a stranger's server about every display, so without a place there is no weather and nothing is asked of anyone.
- **The weather comes from Open-Meteo.** It needs no key and no account, so a display works out of the box and nobody's key is in a public repository.
- **The receiver fetches the weather, not the page.** One place decides what leaves the computer, and the page of a display works without the internet.
- **Coordinates are rounded to two decimals before they are kept or sent.** A kilometre is as near as a forecast needs, and it is a town, not a house.
- **The weather is asked for about every 15 minutes, with up to three more at random.** Open-Meteo has new numbers every 15 minutes, and displays that all ask on the hour would be a flood.
- **After a failure the wait doubles from a minute to half an hour, and an answer is shown for two hours at most.** A service that is down should not be asked 60 times an hour, and old weather is worse than none.
- **`home.weather off` asks nobody, and the sky then has fair weather of its own.** Whoever reads "Off" does not expect the place of the display to leave the house every quarter of an hour. It is also the only way to have the sun and the moon where they are without telling anyone where that is. The price is that the clouds do not follow the weather for someone who only wanted the number gone.
- **The board, the chart and a page of the owner's ask for no weather either.** They show none.
- **The addresses of the weather service and of the town look-up are settings.** Open-Meteo's free service is for non-commercial use, so an office needs a way to its own copy or to a paid key, and the settings page and the README carry "Weather data by Open-Meteo.com" because the data is CC BY 4.0.
- **The unit is automatic by the country of the place.** Nine countries read Fahrenheit, and the owner of a display there should not have to find a setting to get a number that means something.
- **The clock is automatic by the language of the page.** The computer already knows whether its people write 19:05 or 7:05 pm, and `hour12` is left out so that the page asks it.
- **The receiver tells the page whether the computer is small (`lite`).** The page cannot see how much memory there is, and the receiver already measures it to choose the home screen.
- **What the home screen shows is five settings, and the page is told them as `show`.** A name that is hidden on the display has to stay hidden after a restart and be the same on the command line, in the file and on the settings page, which a choice kept by the page could not be.
- **`show.weather` is what the owner wants, and is sent whether or not there is any weather.** A display without a place shows none whatever it says, and the choice is already right on the day the owner names one.
- **A wrong word for one of them is answered with the right ones, `weather = false` included.** Someone who writes `false` for `off` should read "off, simple or detailed" and not the name of a type.
- **`set` takes on, off, yes and no for every switch, the older ones too.** Whoever has typed `set home.show_name off` will type `set overlay.qr off` next, and the settings file still holds `true` and `false`, as TOML has them.
- **`status` has one line for what the home screen shows, in the words `set` takes, and says when the weather is wanted and there is no place.** The line can be read back into commands, and a missing place is the usual reason why a weather that was asked for is not on the display.
- **A board without its name shares the room out above and below, and a chart moves its code up.** The code and the words under it stay as near to each other as they were, and nothing is left standing where the name was. While a notice is up the board keeps the name's room, because that is where a notice stands.
- **The small screens on the settings page are told the display's name, its choices and its weather.** A picture that shows another display's name and no weather cannot show what a switch does, and telling the picture is cheaper than loading it again.
- **The settings page uses the tick boxes and choices it already had.** A row of new switches beside the old tick boxes would be two ways to say on and off on one page.

## Web sender

- **No framework.** The page is 23 KB before the core, and its button is there in less than a second on a slow phone connection.
- **Straight to the display when it can.** A page loaded over plain http on the same network connects without the relay. One loaded over https is not allowed to by browsers.
- **The landing page and the page that sends are one thing.** The same sky of the visitor's hour, the same mark, the same type in the same places. A code typed on the landing page stays where it is while the page under it changes: the line it stands on becomes the trail of the way to the display.
- **Two grounds.** The way to a display is written on the sky, as the landing page writes it. Everything that happens at a display is on one card of paper, as in the phone app and on the Linux home screen. The sky is whatever hour it is, and the card follows the light or dark scheme, so that every sentence on it has a ground that can be measured.
- **The card is low on a phone, and where the code stood on a desk.** A thumb reaches the foot of a phone. On a wide window a card in a corner would be a notice, so its words begin where the words on the sky began.
- **No box for a code that came along.** `/send#code=` and a scanned link begin with "Finding the display". The box with its caret and arrow is only for typing.
- **No choice before the display has answered.** The first design showed its buttons at once and queued the tap. Now they come with the display's name. It costs a tap ahead of time and saves a card that changes under the finger.
- **The display asks after the choice, as before.** Scanning a code puts nothing on a display, and a question that pops up there before anybody chose something would. The choice is made once the browser's own box has closed, not when it opens. That costs one round trip, and closing the box without choosing leaves no question behind. The page looks at what is on a display that knows it with `ask: false`, so one that has forgotten it asks after the choice as well.
- **A display that this browser knows is looked for by its name until it has said what is on it.** It used to look ready at once, for the nine seconds that it takes to find out that it is off.
- **A connection that is down claims nothing.** After a second the heading says that it dropped, in place of "Playing", and after a minute that the display is not online, with a way on. The link is still tried quietly, because laptops wake up, and what was on comes back by itself.
- **A display that says goodbye was switched off, and the page says so at once.** What came from this page is let go of then: it does not go on when the display is back, and the browser's own "is sharing" bar would claim otherwise.
- **A new name goes to the display at once.** The question there and the one on the page are meant to be compared, so they have to name the same thing, also after a typed code, whose way cannot be used twice.
- **A line about what is on goes when something else is on.** It is kept with what it was said about.
- **A screen reader hears the page once it has come to rest.** A scene that is over within a quarter of a second was not seen by anybody either, and two sentences in a row take the first away.
- **A picture of the display only where it is matched against the real one.** While it asks its question (the name it shows, the two digits) and while this browser's screen, camera or photo is on it. It is thin, and its sky is the page's sky. The always-black box is gone.
- **One teal button at most on a card, of a normal height.** Stop is a quiet button with a red square, not a red slab.
- **The sky never costs the cast a frame.** The live scene starts only on the code and on the choice of what to show, after the client is in and the page has been still, and it stands still while something is picked, sent or shared. A card that draws in software, less motion, little memory, two cores or data saving: the still. The card's name is read, because headless and virtual machines do not own up to drawing in software.
- **Sky, type and first script are the site's files.** `site/shared.ts` makes them for both builds under the same hashed names, so the step from one page to the other fetches nothing twice and the service's bundle has each once. The price: building the page needs `bun` and the folders `site/` and `apps/receiver-linux/ui/screens/sky/scene`.
- **The cut of the typeface, and the whole one for other letters.** The site's cut has the letters of English and is a fifth of the whole. A display called Küche brings the whole typeface in by `unicode-range`, and nobody else pays for it.
- **Picture and type after the part that reaches the display.** They are named once the client is in, or at once in a browser that notes it has had them (`contrail.type`, `contrail.sky`, which the landing page writes too). That part and its WebAssembly are asked for together at the script's first line, which brings the reach to the display forward by a seventh on a slow phone. From the page's head they made the first picture later.
- **Known displays on both pages, as slips of paper under the code.** They are the quicker way, and the same storage is read on the same site.
- **The hour is looked at again every minute.** The sky, the ink on it and the colour around the page were chosen once, at load, and a tab left open from the afternoon had the day's ink on the night. Both pages now go by one function (`site/src/wear.ts`), which the first script uses too.
- **The low sun has dark ink on both sides of the day, and the day begins at 11 degrees.** The morning between sunrise and a high sun was "dawn", with light ink on a sky that the live scene paints pale. Measured on the live scene with the clock set, light ink reads there only from 11 degrees up.
- **A veil that reaches as far as the words, and a little more shadow, not a plate.** By day the deeper blue holds down to the known displays, in a low window nearly to the foot, and on an upright one the pale air under dark ink begins higher. Small light letters have a soft shadow in the sky's own dark for the cloud that drifts under them. A plate behind the words would have read at any hour and taken the sky away.
- **On the live sky the middle of a text has to stand at 4.5, not every letter.** Clouds move, and a veil that made a white cloud dark enough for white letters would leave no sky. The stills are held to 4.5 for all but the faintest twentieth of the letters, the live sky to 4.5 in the middle and 3 at the faintest.
- **A scanned link leaves the address at once, and the tab keeps it.** It used to stay until the display remembered the browser, which a display that asks nobody never does. `sessionStorage` is gone with the tab, is not in the history and not in a screenshot, and lets a reload find the display again.
- **The first stylesheet stays for the desktop app.** `apps/desktop/ui` imports `styles/main.css`. The page itself uses `send.css`.
- **On a connection that carries less than 1 Mbit/s the sound gets 64 kbit/s, and 192 again above 2.** Chrome sets aside for the sound all that it may take, whether it needs it or not. At 300 kbit/s that left 50 for the picture, and a third more pictures come now.
- **A cast that was stopped on the page is gone at once, whatever the display still says.** For a quarter of a second the page said that somebody's screen "goes on without it", which is the opposite of what they had just asked for. If the display never heard of it, its word counts again.
- **A browser that goes by an earlier no is told from one that may not share.** Firefox keeps a cancelled question for the tab until the person reloads the page, and a reload that the page makes itself does not count, so there is no button for it.
- **"Open in the app" is offered on phones, on pages of any other site than contrail.sh, and nowhere else.** Links of contrail.sh open the app by themselves. Most people have none, and nothing can be downloaded yet.

## Design

- **Sky is the default home screen, and board on machines with 512 MB of memory.** Sky is the only one of the three that shows what the name means, and the time of day changes it. Its finished pictures take about 20 MB more than the board in WebKit (275 against 253 MB for the page), which a Raspberry Pi Zero 2 W may not have to spare.

- **Mona Sans for everything, Mona Sans Mono for what is copied.** One family with a width axis gives a thin clock, text and wide capitals for names and codes, so the product has one voice. Both are under the Open Font License.
- **The font files are GitHub's own, unchanged.** The licence reserves the name "Mona" for unmodified copies, and a subset is a modified copy. The kiosk overlay needs static cuts, so those are named "Contrail".
- **A code is wide capitals with a trail and a teal dot between its groups.** It is read aloud and typed, not copied, so it does not need a fixed pitch, and the trail makes it ours.
- **The sky is drawn, not photographed.** A drawn sky can follow the real hour, the moon and the weather outside, needs nothing fetched from anywhere, and aircraft can leave trails in it.
- **The sun and the moon stand where they really are for the place.** A glance at the display then says what it is like outside, which a wallpaper cannot.
- **The sky screen is two halves, a scene and a face.** The sky can be rebuilt without touching the clock and the card, and the face still works when the scene cannot draw.
- **The sky is there in three dimensions, and the painted one is gone from the display.** The first sky was one picture after another, and close to it, or in motion, that could be seen. Clouds, trails and the land below are now volumes and meshes in one light (`sky/`), and the landing page has the same ones.
- **The display looks out over a bay, and hangs above the clouds as well.** A strip of sea and coast tells how large the sky is. Above the clouds it is always fine, also on the grey days that a display has many of, so the two take turns unless its owner says otherwise.
- **The land's north lies wherever it is wanted.** The land is made up, so the heavens turn about it a little slower or faster than outside: sunrise, sunset and the moon all come to pass in the picture. How high they stand, and when, is true to the minute.
- **Which aircraft fly, and where their trails lie, follows from the time alone.** A display woken at any moment shows a sky that looks as if it had been there all along, old trails included.
- **A display whose processor draws has finished pictures of the same sky.** The new sky is far too much for it, and one a minute would be too. All pictures of one weather show the same clouds with the sun at another height, so two of them laid over each other, by how near the hour is to each, are the light of any moment.
- **The receiver says which computer that is, and the page finds it out for itself too.** WebKit gives every graphics card the same name. A Raspberry Pi and a Linux without a graphics card are known beforehand, and for the rest the first frames are measured behind the picture, before anybody sees them.
- **How finely the sky is drawn follows from what its own frames cost, less the time it takes to hear of them.** On a hosted Mac 10 of 23 milliseconds were waiting for the answer, and the display went down to the plainest sky, or to pictures, on a card that was busy for a third of its time. What was too much is tried again after an hour, then after two, up to a day, because something else may have kept the card busy and a display stays on for weeks.
- **Every display begins with a picture.** It is there in a tenth of a second, and the living sky takes some seconds to be made.
- **The glass of the card is drawn by the scene, not with `backdrop-filter`.** The canvas is copied smaller and smaller on the card itself, which costs next to nothing, where a filter over a canvas costs a blur on every frame.
- **The QR code is short trails on paper, with a quiet zone of four modules.** It is ours at a glance, and it read as far as squares did when we tried, because a reader looks at the middle of each module.
- **The home screen says as little as it can.** The name, the time, the temperature and the way in: whatever else there is, an owner can ask for. The sky is the picture.
- **The time is a fourteenth of the height of the display, and the card a seventh of its width.** The first version was three times as large, and what is read across a room is the code, whose capitals keep 3.4 per cent of the height.
- **The card is one sheet of paper whose margin is the QR code's quiet zone.** A plate on a card would need a margin of its own, and without it the QR code has larger modules in a smaller card.
- **From dusk only the QR code stands on paper, and that paper is dimmed.** In a dark room a white card would be the brightest thing in it, and a QR code has to stay dark on light.
- **The display's name takes its ink from its own corner of the sky.** At noon the top of the sky is deep blue and its foot is nearly white, so one ink for both would be wrong for one of them.
- **New weather drifts in over a minute and a half.** A report comes every quarter of an hour, and a sky that changed at once would draw every eye in the room to a wall that should be calm.
- **The minute changes in one frame.** A digit that fades out and in is gone for a quarter of a second, in the one thing people look at.
- **The weather is drawn in thin lines.** Beside thin digits, a solid cloud was the heaviest thing on the display.
- **The prompt's bar counts down in steps of a second on the page.** A bar that glided for a minute kept two cores busy on a display without a graphics card. The kiosk draws its own bar and can afford ten steps a second.
- **The mark is three streaks, and the word beside it is drawn as outlines.** Both are the owner's design. The word is Geist, which nothing else here uses, and a font for one word would be 29 KB on every page.
- **The accent colour is the teal of the mark.** It was orange before there was a mark, and the two together looked like two brands.
- **`design/tokens.json` is the one tokens file**, and `design/tokens.css` is made from it, so that native apps can read the same source.
- **The receiver UI is plain modules with no framework or build step.** It has to start fast on a Raspberry Pi Zero 2 W.
- **The sky is judged by whether its pictures come when the screen wants them, and only then by what they cost.** A page that rests draws less often on purpose, a screen may have fifty turns a second, and a card with little to do slows down: each of these was once taken for a slow card, and the sky went down to its coarsest step while somebody read.
- **A step of the sky says how many pixels it draws, not which share of the window.** A small window used to be drawn at a third of its pixels on a card that could draw all of them.
- **A fair day has little high cloud.** Fibres over the whole sky are striking once. They were in nearly every picture of the display, and there they look like a painted effect.
- **A display that stands upright has finished pictures of its own.** The wide ones were enlarged to nearly twice their size on it. They take 5 MB more in the program.

## Hosted relay

- **One Worker serves the API, the sockets, the web sender and the site.** One thing to deploy, roll back and pay for.
- **Files are served without running the Worker.** They then cost nothing and stay up when a day's requests are used up. Their headers are written into a file at build time, from the same code that sets them on a relay of one's own.
- **Each file with a hash in its name has a header rule of its own.** One rule for the folder would also let browsers remember for a year that a file is missing, and right after a deployment one can be.
- **`www` redirects files with a `Refresh` header.** The Worker does not run for files, and running it for every page only for that name would cost a request each time.
- **`contrail.sh` was switched on by taking the `#` from two lines of `wrangler.toml`.** Until then nobody could put an unfinished site on the real name by mistake, and there is no flag left to forget.
- **`ping` is 60 seconds, not 30.** The room wakes up every third interval to look for silent devices, and that is most of what an idle display costs. Longer would not do, because Cloudflare drops a socket that has been quiet for 100 seconds.
- **Limits are counted in one object for each address, and written down only when it comes near one.** Counting them all in one place would let a flood from many addresses take the codes down with it, and every row costs.
- **The object that counts an address does not know which one.** Cloudflare's analytics list objects by name.
- **Cloudflare's log of invocations is off.** It holds the address of every request, and codes and device IDs are in some of them.
- **Everybody gets Cloudflare's STUN server, with or without a TURN key, and no other.** It is free, but it does not answer libnice before 0.1.23, so displays on Linux need the key to be reached from another network. Google's server would answer them, and would learn the address of everyone who casts.
- **TURN is limited by credentials, and by measured traffic if the relay may read it.** Nobody knows beforehand which cast will need TURN, so the number of credentials says little about the bill.
- **Over a limit of TURN, devices get STUN instead of an empty list.** Many casts then still work.
- **The renewal of a code writes one row.** It was two, because of an index that only the clearing up needed. Displays renew 288 times a day.
- **A frame that waits for a limit holds up only its own socket.** Every `pake.a` asks another object. With one queue for the room, one stranger's burst of them kept everybody else waiting for ten seconds, which is as long as a handshake may take.
- **Whoever was refused is not asked about again until the time is up.** The answer cannot change before that, and every question is a request that is paid for.
- **A full room takes a seat from the address that has the most.** Device IDs are free to make up, so eight sockets for each of them let one computer fill a room for good. An address that has the most already gets no more, or two of the same school would push each other out in turns.
- **New codes, open sockets and envelopes are also counted for each address.** The limits of the protocol are for each device or each socket, and one computer can have thousands of both.
- **Envelopes are counted by the hundred.** Counting costs a request, and twenty envelopes cost one. A usual cast never gets that far.
- **TURN credentials are counted for each address and day, and a day gets a tenth of the month.** Made-up devices at one address could take the whole month in half an hour. We do not ask whether the display is online, because a made-up display is as free as a made-up sender, and asking would wake a room for every honest request.
- **A room still takes 64 sockets that have not signed in.** Fewer would not bound the memory, because Cloudflare hands over whole frames of up to 32 MB, and it would turn away a class that opens the same link at the same moment. Cloudflare itself closes sockets that ask for too much at once: 24 such frames left a display's connection alone.
- **Rooms are reached by number, not by name.** Cloudflare's analytics keep the names for 90 days, minute by minute, and a room's name was the device ID of its display.
- **Sockets remember a number for the address they came from, not the address.** A display's socket stays open for days.
- **A room starts again when a device goes on sending on a socket that is closed.** On Cloudflare only the device can end the connection, and each frame it sends until then is paid for. The others lose a second, and that address an hour.
- **The registry wakes to clear away codes and TURN counts, at most every five minutes.** Before that they went only when a display asked for a new code, and the page on privacy could not name a time. An alarm for each code would have been exact, and would have cost a request for every one of them.
- **`turn` is listed only with a TURN key.** With STUN alone the relay said that it had a server to pass video on, and people read that on the status page.
- **There is a switch that closes every socket.** Neither a spending limit nor a firewall rule reaches a socket that is already open.

## Site

- **The code field comes first on contrail.sh.** People arrive there from a display that told them to type a code.
- **The sky is the page.** Of three designs it was the only one that could not belong to another product: the first screen is the display's own live sky at the visitor's hour, and the page goes through one day.
- **A display stands on the second plate and goes through a cast as the page is moved.** Nobody should have to imagine what the thing looks like, and one display that changes says more than a row of devices.
- **Its face is set with the receiver's own numbers, not shown as a picture.** It stays sharp at any size, weighs nothing, and cannot drift far from the real home screen without someone noticing.
- **Contrast comes from the sky, not from shadows.** Stills are chosen and framed for calm sky behind words, with a little more depth overhead or haze near the ground, because a soft dark shadow behind white type looks smudged close up.
- **Ink and placement change from plate to plate.** Each sky has one tone where words read without effort, and the same layout five times reads like a slideshow.
- **An empty code box holds only a stroke that waits.** A faint example in the box looked like a value that was already there. The example stands in the line under it.
- **What exists and how far it is stands in one file, `site/src/platforms.json`.** A state that has to be changed in three places is wrong in one of them within a month.
- **"Works today" means run for real on that system.** An emulator, a simulator or CI is "in testing", so that the page never promises what nobody has seen.
- **Links to pages that are not written lead into this page or the repository.** A landing page must not ship with dead links.
- **A blocking script of a few lines chooses the first sky.** Without it the evening sky would flash before the visitor's own on every visit. It is on the same host and a fraction of a kilobyte.
- **A finished code stays where it was typed, and its line becomes a trail.** The page that sends begins with the same sky, the same code and the same trail, and the two feel like one.
- **The site is built by Bun alone.** A few plain pages, two stylesheets and some small scripts do not need a bundler's configuration, and one script makes them the same way on every machine.
- **The pages for reading are paper, with a strip of the sky along the top.** A whole sky behind long text makes it harder to read, and a page without any sky would belong to another site.
- **Each of those pages has its own hour, and in the dark all have the night.** The landing page goes through one day, and the pages behind it are places in that day. A bright noon above the night's ink would be two lights at once.
- **A command on the site has to stand in the README it comes from, and the build stops when it does not.** A site that is written once and a README that changes every week drift apart, and a command that does not work is worse than none.
- **Links into the repository are checked when the site is built, with the heading they point at.** A renamed file should break the build and not a visitor's click.
- **`/status` asks from the visitor's own browser and keeps no history.** A record of uptime needs something that watches all the time, and we have no such thing, so the page says only what it has just seen.
- **`/privacy` repeats the weaknesses that section 17 of the protocol names.** A page that lists only what is protected reads like a promise, and the code does not keep promises it has not made.
- **The states on the site are stricter than those of the READMEs.** "Works today" is for what a person has run on the thing itself, and what only tests have run is "in testing", even where its own folder says that it works.
- **Every plate says its one thing at the same size.** A headline that is twice as large as its neighbours is the loudest thing on the page whatever it says, and one that shrinks beside a picture reads as a footnote.
- **In a wide window the four sentences stand in two lines over the display, not beside it.** Beside it, either the words or the display had to be small, and the display is what a visitor has never seen.
- **What plays on the display is somebody's screen, with a page and a pointer on it.** Another sky read as a change in the weather. A recipe on a kitchen's television is plainly a person's own thing, and it is drawn, so no photo had to be invented.
- **The device that asks is a laptop.** A browser on a phone cannot share its screen, and the picture must not show what the words beside it rule out.
- **While the display asks, its face is out of the way.** The real card lies over the clock too, but in a picture that small a half-covered number looks like a mistake.
- **The list on the landing page is a name and a state, one line each.** What each part does and how far it is stands on `/apps`, and saying it twice made the landing page three phone screens longer.
- **The skies begin to change with the first turn of the wheel, and words arrive with the light.** A whole window of sky without a word looked like the end of the page.
- **One link on the first screen says that there is more.** A sky that fills the window exactly gives no other sign of it.
- **The site says what the hosted service does today, not what the protocol can do.** Across the internet a link plays, and a screen or a file does not get through everywhere, until the service has a server that passes video on.
- **A pasted link from a display opens that display on this host, and one that names another service is left to that service.** A link is no code, and each service serves its own page that sends.
- **The scene asks for a graphics card that is one.** Drawn in software, its first frame holds the page for over a second, and the still sky is the same picture.
- **The logo over the sky stays in one colour and at the page's own margin.** A teal mark has no contrast on a blue sky. The page that sends has the same logo in the same place.
- **The first sky is deepened as soft light, not tinted.** A flat navy over the day made white letters readable and turned the sun lilac and the clouds grey. Soft light deepens the blue and leaves white white, so the sun, the clouds and the trails keep their light. Where the code stands, whatever is brighter than the blue of that height gives way to it, softly, and nowhere else: a quiet place in the sky and not a shade over it. Both layers are in `site/src/veil.css`, which the page that sends takes too. The scene itself is untouched, so the display, Android and Apple keep their sky.
- **The depth is the same across the whole sky, and the quiet place has no edge.** A quiet place that also had to deepen the blue showed as an oval, because the sky beside it was paler. The soft light now goes over the whole width down to under the words, twice where the sun is low and its sky pale, and the sky pales towards the ground below that as a clear one does. What is left for the quiet place is clouds and trails behind the lines of words, in a blue that is there anyway.
- **Under three and a half degrees the low sun has light ink.** The sky overhead is deep again by then, and the pale veil that dark ink needed there made the sunset milky. Between that and eleven degrees the air is pale and the ink is dark, lifted by soft light instead of a cream tint.
- **One rule for who gets the live sky, in `site/src/wear.ts`.** Both pages read the graphics card's name, because Chromium without a card does not own up to drawing in software and the scene then held the landing page for three seconds. `?live=1` still starts it anywhere.
- **The landing page flies the sky's own journey, and adds only a turn of the head.** `flight.json` gives each station a share of `journey(u)` and how the camera is turned there, so one day from night to nightfall is flown without a cut and the words still find calm ground. A flight of the page's own would have had to be kept in step with the world by hand.
- **The first screen stays the stylesheet's drawing, and the living sky comes out of the dark after it.** The sky's own rim is brighter and has stars behind the words. The drawn one is there before any script, and nobody sees a change that happens in the dark.
- **Between two stills the page passes through haze, not through the dark.** Each station has the colour of its air. The still that is left is pushed into and thins out into it, and the next comes out of it. Going out into the dark of the hour left whole windows empty between the stations.
- **The living sky takes over only while the page rests.** Everything is made and every station drawn once where nobody sees it, because a card stalls the first time it draws a thing, and a stall in the middle of a scroll is what a visitor remembers. It does not begin while a code is typed.
- **The room is the sky's own room, darkened.** A layer that multiplies turns its lamp light into night and leaves wall, floor and furniture what they are, with the display as the light. A flat navy over a cream room was two rooms.
- **How far a platform is, is said once.** The board is three cards of names with one lit mark for what works today. A badge on every row said "In testing" nineteen times.
- **Stills are drawn by the engine at the page's own cameras** (`e2e/graphics/landing` takes `way.js` and `flight.json` from the site), so the living sky can take over from a still without a jump, and a computer without a graphics card sees the same flight.
- **The living sky is asked for only where a graphics card is found, and before anything of it is fetched.** A computer that draws in software would fetch 200 KB to be told no.
- **Shade lies under the column of words, not over the picture.** It comes and goes with the words and has no edge, so the picture keeps its light where nothing is written.
- **Where it works and that it is open stand on solid ground.** A board of fifteen rows and two samples of code cannot be read on a moving picture, and the sky is not drawn while the window is on that ground.
- **In the room the display is the picture's own, and the page lays the real face on it.** The camera stands square before the wall for that, at a place worked out from the shape of the window.

## SDK and extension

- **The web sender uses the SDK that others get.** What we do not use ourselves would be broken without anyone noticing.
- **The web sender keeps one line for each part of the SDK it uses, in `src/contrail/`.** Its tests did not change by a letter for the move, which is how we know that the move broke nothing.
- **The package that is published is made in `sdk/js/dist`, and the folder itself is private.** The rest of the repository uses the TypeScript as it is, with no build step in between, and nobody can publish the source by accident.
- **`new Contrail()` is there at once and loads the engine when something needs it.** A page should not pay 145 KB for a visitor who never presses the button.
- **A client asks its storage every time when it can, and keeps a copy only when the answers come later.** Other tabs write to the same list of displays.
- **The button is light unless the page says it can be dark.** `light-dark()` follows the page's own `color-scheme`, where the visitor's setting would put a dark card on a white site.
- **The button is set in the system's type.** 308 KB of typeface for one button on somebody else's page would be rude.
- **Its sizes follow the visitor's text size and not the page's `rem`.** Some pages make a `rem` 10 pixels.
- **The words for failures are a file of their own.** They are a third of all words, and the button had to stay under 15 KB before a click.
- **The page's own player plays along, muted, while its film is on a display.** Every player that is built on a `<video>` then goes on working, at the price of loading the film twice.
- **The button does not come back to a display by itself after a reload.** It would have to load the engine for everybody who opens the page. It remembers its cast for the tab, and picks it up when the visitor picks the display.
- **The button keeps its keys to itself, except Tab and Escape.** The page sees a key from in there as one on an element that is no box to type in, and the shortcuts of its player acted on every letter of a code.
- **The button has no `state` attribute until something has happened.** Pages that a server renders are compared with what the server sent.
- **The button's events do not bubble.** Its `close` would otherwise close the dialog of a page that it stands in.
- **The SDK says which program it runs in, and a page can name itself.** The logs of a display would otherwise call every site the web sender.
- **A connection is asked for its offer before it is told to take it, and another one tries when it refuses.** Chromium loses the certificate of one connection in twenty that follows on another on a busy computer, and one in some hundred of the first ones. It refuses its own offer then, and the cast ended with "Something went wrong" before the display had anything to show. Asked in two steps it did not happen in 20,000.
- **A sender that gets no pictures out of its encoder moves on to the next codec after three seconds.** Firefox on Linux offers H.264 through a library of the system and then sends nothing, and the display stayed black.
- **A film that does not come is an `end`, and not a `cast` that fails.** The display answers as soon as it has taken the address, so that a slow stream does not look like a failure. The documents and the samples say so.
- **The library ends a mirror and a file with its page.** The display cannot tell a page that has gone from a network that is slow, and kept the last picture for half a minute. Whoever builds on the library would have had to know that.
- **A link asks its own relay what is wrong, after the first socket that was turned away.** A browser does not say why that happened, and people were sent to their own router while the relay was down. One that is only slow still gets all of its 20 seconds.
- **What was on before is over when the next thing is on its way.** Whether the display then takes that or not, the old one is gone from it.
- **The extension installs without a warning.** What Chrome needs to hand over a tab reads "Read and change all your data on all websites", so it is asked for when somebody sends a tab for the first time, with an explanation before it.
- **The extension starts itself again after that permission.** Chrome hands over a tab only when the permission was there before the icon was clicked on it, and it remembers the click until the tab goes to another site.
- **In Chrome the cast lives in an offscreen document, and the popup only shows it.** A popup is gone with the next click elsewhere. The offscreen document may even open the browser's picker without a click, so no other page is needed.
- **A tab, a window or a screen is captured last, after the display has said yes.** Chrome closes the popup when it captures the tab, and the popup is where the number has to be typed.
- **The sound of a tab goes on playing on the computer, with a switch to turn it off.** Capturing a tab silences it, and somebody in another room from the display would wonder why.
- **Firefox has no "This tab".** It has no interface for it. Its window can be sent instead, from a small window that has to stay open, because the picker needs a click in a page that stays.
- **In Firefox the background holds the cast of a link or a video, and asks the browser for something every 20 seconds while one is on.** The popup held it before, so nobody was there to change the icon or to put the page's player back once it had closed. Firefox ends a background that has been quiet for 30 seconds, whatever sockets it has open.
- **Where the page's player was is kept in memory only.** It has the address of a film in it, and a tab loses its number with the browser anyway.
- **The popup does not look into frames of other sites.** That would take the permission for all websites. The menu on the right mouse button reaches those videos without it.
- **The code of the extension is not minified.** People who review extensions read it, and it is loaded from the disk.

## Android

- **No Google Play services.** One receiver then runs on Google TV and Fire TV alike.
- **Every device shows a finished picture of the sky at once, and most televisions only ever show those.** They were drawn beforehand by the same engine at its best step. A stick has 1.5 to 2 GB of memory for everything, and a graphics card far below those that the engine was measured on.
- **The living sky is the engine of all other displays, in a WebView under the native words.** Seven thousand lines in another language would be a second sky to look after, and that is how the first one grew old. The WebView of Android TV and of Fire OS is a current Chromium with WebGL 2, and where it is not, or where the card is too slow, the picture stays.
- **The page in the WebView reaches nothing.** It is served out of the app at an address that no name server knows, everything else it could ask for is answered with "not found", and it talks to the app over one message port, not over an object of the app's that a page could call.
- **The living sky has to be better than the picture in front of it.** At its plainest step the engine draws a sixth of the pixels, which looks softer than the finished picture, so a device that cannot do more keeps the picture. What was found is remembered until the app or its WebView is another one.
- **When a cast begins, the page and its process are ended.** A film needs the memory, and the picture is there again in a moment.
- **Everything that can be plain Kotlin is.** The receiver without its pixels, and which finished pictures make the sky of a moment, run on any computer, so the conformance suite and pictures of every screen need no emulator.
- **The apps start at Android 9**, which is Fire OS 7. Older televisions are few, and pictures, services and secure keys work differently on them.
- **The apps target Android 16.** From 17 on, an app has to ask for permission before it may talk to its own network.
- **A small HTTP server of our own** takes the sockets of devices nearby and serves files. Android has none, and the two requests it has to know are fewer lines than a library's setup.
- **Any certificate is accepted from a server on a private address**, and nowhere else, as on Linux. Nobody could give it a real one, and what passes through it is sealed.
- **A television takes casts only while the app is on it, without a background service.** Android lets no app come to the front by itself, so a cast to an app in the background would play where nobody sees it. The display is gone for everyone as soon as something else is on the screen, and whoever was connected finds it again by themselves when it is back.
- **A number turns into buttons at the first press of the remote.** The number is there to show that somebody is in the room, and a remote in the hand shows that too.
- **Mirrors are shown as soon as they are decoded.** WebRTC would hold pictures back to space them evenly, and a mirror that lags is worse than one that is a little uneven.
- **The phone looks like a display.** The same sky, the name in the same place and one card low on it: whoever has seen the one knows the other, and one kind of screen is less to get right than a dozen.
- **The phone's sender is the desktop's in Kotlin, and passes its tests.** Two that behave differently would each have bugs of their own. A program without a phone takes the same commands, so most of it is tested in seconds.
- **The phone sends H.264, with VP8 only for an encoder that fails.** Every display takes it, and phones have encoded it in hardware for ten years. WebRTC's own list leaves it out on chips it does not know, so the encoder is chosen here.
- **The sound of a mirror is what the phone plays, and the microphone is never opened.** People see a light when it is, and would be right to ask why.
- **The sound of a mirror is off until somebody wants it.** Android asks for permission to record audio, and a question like that in front of the first mirror would frighten people away from it.
- **A phone that shares its screen stays on.** Android ends the sharing when the screen locks.
- **Codes are scanned with ZXing.** What Google offers needs its services, and would not run on every phone.
- **A phone that is also a display has two sets of keys.** To everybody else it is two devices, as a Mac is.
- **Only our own server's links open the app by themselves.** Android checks each server that an app names, and the app cannot know the others.
- **A file that a display on the network has not come for after five seconds goes over the media connection.** Many networks keep the devices on them apart. A display only gives up after a quarter of a minute, and some then say that they cannot play it.
- **A file that was shared stays open for as long as it may be needed.** The permission to open it ends with the screen it was picked on, and a film is longer than that. It is read while the person picks a display, because a photo in the cloud can take a while.
- **What cannot be read any more counts as missing.** Televisions are switched off at the wall. A display that has to be asked again is a nuisance, and one that never starts again is broken.
- **A cast gets a new media connection when an address that it went out from is gone.** WebRTC moves to another network by itself, but the displays for Linux and Windows go on answering on the old one, and their picture stood still for ever.
- **The service that films the screen ends itself, and nothing else ends it.** Android ends an app whose service is stopped before it could show its notification.
- **On Android 10 to 13 a cast holds the older lock on the Wi-Fi.** The one for low latency works only while the app is in front, and a mirror is mostly of another app. From Android 14 on there is none for that.
- **The whole suite runs every night as well.** The apps carry the engine of the sky and its pictures, which change more often than anything in `apps/android`, and starting twelve emulators for each of those changes would keep everybody waiting.
- **Five seconds after a film or the living sky has gone, the app gives back what nobody uses any more, and the rest of the WebView stays.** After a living sky the television has about 200 MB where it had 104. Two thirds of the difference are pages of the WebView's own program, which Android takes back whenever it needs room and which only leave with the whole app. About 25 MB are really in use. A process of its own for the sky would give those back too, and a second program to look after is a high price for that. A film alone leaves nothing behind.

## Apple

- **The Xcode project is generated.** A generated project can be reviewed and merged, and Xcode's own file cannot.
- **What needs no framework of Apple's is built and tested on Linux too.** A round there takes seconds and one on a rented Mac ten minutes, and the conformance suite found its first bug there.
- **Everything of an app runs on the main actor, the core included.** A call into the core takes microseconds, and one order of events is worth more than a second thread.
- **The sky is the display's own finished pictures at once, and a page in a web view draws the living one behind them.** The engine is written once, in WebGL, and WebKit runs it as it is. A copy for Metal was what the apps had, and it stayed at the sky of a week ago. Which picture belongs to an hour is written once more in Swift, and held to the answers of the display for Linux by tests.
- **The page of the sky reads one folder of the app and nothing else.** It is served by the app itself under an address of its own, with a policy that forbids everything else, so a web view brings no web along.
- **The app's own screens on an iPhone, an iPad and a Mac keep to pictures.** The sky is what words and a card stand on there. A device in the hand has better uses for its battery, and one that sends its screen needs its graphics card for that. As a display, the same device draws the living sky.
- **The sky's window is closed for a cast, and when nobody has seen it for a while.** Its process and what it holds of the graphics card are worth more to a film than a sky that is there again two seconds sooner.
- **On an Apple TV the sky's engine runs in JavaScriptCore, on a WebGL of our own over Metal.** There is no web view, and a sky written a second time would soon be another sky. What the engine asks for is some seventy calls and a hundred and thirty programs, all of it known when the app is built, and the pictures are those of a browser to less than one step in 256.
- **Its programs are translated when the app is built, and its land is made then too.** A translator in the app would be large and slow, and an app on Apple TV gets no compiler for JavaScript, without which the land takes more than a minute.
- **WebRTC is LiveKit's build.** It is the one that also has a slice for Apple TV.
- **Addresses of displays come from the system's DNS-SD calls, after `NWBrowser` has found their names.** The core opens its sockets by address, and `NWBrowser` gives only names.
- **A Mac that is a display has other keys than the Mac that shares.** Both would otherwise be one device to everybody else, and it could not share to itself in a test.
- **The Apple TV asks with buttons from the start.** Whoever opened the app had its remote in their hand, which is all that the number is there to find out.
- **Apps start at iOS and tvOS 17 and macOS 14.** The system's picker for sharing a screen begins there, and so does WebRTC on Apple TV.
- **A mirror from a Mac has a WebRTC factory of its own, whose audio engine is connected to no device.** The usual one takes sound from a microphone, and would ask for it.
- **The app for iPhone and iPad has the sky behind everything and one card on it.** It is the composition of the display's own home screen, and the card is that of the page that sends, so that a person knows it wherever they meet it.
- **A code is typed on the sky, in the display's type.** The two can then be compared letter by letter, and it is what the landing page and the page that sends do.
- **From iOS 27 the app sends the screen itself, and before that an extension does.** ReplayKit's extensions are deprecated, and a second process with 50 MB of memory is worth having only where there is no other way.
- **The extension is lent the display through the keychain, and there is no app group.** Keys belong in the keychain anyway, and one kind of shared storage is enough.
- **What several of our apps do to show something is one class, `Sharing`, and what a screen says is one value, `SendView`.** The value can be made without a display, which is how every scene is photographed.
- **"Send to Contrail" sends by itself and does not open the app.** iOS gives such an extension no way to open its app that Apple supports. So a file plays for as long as the sheet is open, and says so, and a link plays on without it.
- **The entitlement `com.apple.developer.screen-recording` is left out, although a sample of Apple's has it.** It is in none of Apple's lists, Xcode cannot get a profile with it, and others report that capture works without it.
- **What is lent is good for two minutes and one start, and names the cast that it may replace.** The system can start the extension from Control Centre, without the app and without anybody having looked at the display.
- **The apps say nothing about encryption in their `Info.plist`.** App Store Connect then asks, and the answer is the owner's.
- **A typed code is looked up on the network and at the site, also when the first has found it.** Two displays can have the same first half, and only a person can say which one the code was read from. The site gets three seconds, because a display at home has to work without the internet.
- **No more than three pictures of a mirror wait for the encoder, and the next one is left out.** Each takes several megabytes, of which the extension has fifty, and each makes everything after it later.
- **The receiver for Linux is tried from the Apple apps in a Linux inside of a rented Mac.** Two rented machines have no way to each other for pictures without a TURN server, and a Mac with a virtual machine has one.
- **Colours that are no tokens are read out of the style sheets that have them, by the script that writes the tokens.** It fails when a style sheet no longer says what it wants.
- **Everything about signing is in `Signing.xcconfig`.** One line is enough to sign the apps, their extensions and their shared keychain.
- **Debug builds take commands on a port of their own machine.** A test then presses the same buttons in the simulator, on a Mac and in the program for Linux, and release builds contain none of it.

## Desktop

- **The desktop app shares its media code with the Linux receiver.** Two copies of a WebRTC receiver would drift apart.
- **The Linux receiver is three crates: the player, being a display, and the display itself.** Windows needs the first two as they are, and only what puts pixels on a screen differs from one system to the next.
- **The app starts the receiver as a program of its own.** On Linux Tauri draws with GTK 3 and the receiver with GTK 4, and one process cannot have both. On Windows nothing forces it, but one way for both is less to test, and a film that takes the display down leaves what is being sent alone.
- **The display ends when its input is closed.** That works on both systems, also when the app crashes, and Windows has no signal that would do it.
- **Everything about sending is one task without a window.** The tray, the keys, the command line and the page all ask the same thing, and tests run it on a computer without a screen.
- **The page is told the whole state every time.** It is small, and a page that keeps a state of its own sooner or later shows another one.
- **The window takes the web sender's stylesheet and icons, and has words of its own.** The two should look like sisters, but a page has to be kept open and an app does not.
- **The part of the screen to share is drawn on a still picture.** Wayland tells no program where its windows are, and on a picture that does not matter.
- **OpenH264 where there is no hardware encoder, and never x264.** x264 is under the GPL. OpenH264 is under BSD, and on the four cores of a laptop it keeps up with 1080p30.
- **An encoder has to encode three pictures before it is used.** Drivers are installed on machines whose cards cannot do it.
- **An encoder that fails later, or stops giving anything for three seconds, is replaced by the next one in the middle of the cast.** It is left alone for ten minutes, because a card may only have been busy with a game.
- **A picture that is too small for the encoder is enlarged, and gets bars if that is not enough.** Chips begin at up to 160 pixels, and each says at how many.
- **A large picture leaves over some 40 milliseconds, and the last two thousand packets are kept to be sent again.** A desktop full of text is hundreds of packets at once. A display on Windows has room for 64 KB of them, and with one missing it stayed black and asked for ever.
- **A display does not guess when the next packet of a mirror comes, and asks for one that is missing.** GStreamer's jitter buffer guesses, from how often there were pictures. When a desktop stood still, it wrote off the first packet of the next picture before that was sent. Asking has to be switched on by hand with GStreamer 1.24: with one packet in fifty lost it is the difference between a stutter and a picture that hardly moves.
- **The sound of a mirror comes out of a pipeline of its own.** Speakers come and go, and an error there would otherwise end the picture too.
- **The answer to the desktop's question is only kept for a screen, never for a window.** Plasma does not look at what it was for, and would share the old window when somebody asks for the screen.
- **Waking up and another network are noticed by looking at the clock and the addresses every two seconds.** It is the same few lines on every system, where each has another service to ask.
- **Without a tray the program ends when it has nothing to do.** Nobody could find it or end it there.
- **The app paces the pictures and repeats the last one itself.** A desktop gives none while nothing moves, and a display that has just connected would stay black. One place does it for every source, and it does not depend on which PipeWire a system has.
- **A connection through a TURN server is made anew at three quarters of the life of its credentials.** Otherwise a long cast would end in the middle of a film.
- **The keys that stop sharing are only taken while something is shared.** The rest of the time they belong to other programs.
- **On Windows those keys are Ctrl+Shift+F9.** Windows takes AltGr for Ctrl and Alt together, and Ctrl+Alt+S is how people in Poland write an ś.
- **The display uses the app's site only as long as nobody has chosen one for it.** It is the same display when it is started without the app, and "none" is a choice too.
- **The `.deb` is put together by a script of our own.** It holds two programs, file manager menus and an AppArmor profile, and needs no download of a bundler.
- **On Windows the video is a window under a WebView2 with a clear background.** Windows draws the two together, so the pages of the Linux display work as they are.
- **The Windows installer fetches GStreamer, and does not bring it.** Most of it is under the LGPL, and nothing under that licence is handed out by us. GStreamer's own project publishes the same libraries as packages on PyPI, and the installer takes the 109 files that our programs need out of them, 28 MB, each with the hash that it had when ours was built. The price is that the installation takes the internet. One file with everything in it would need the owner's word first, because of the licence.
- **A list names every library that we use on Windows, with its version, licence and source archive, and the build stops at one that is not on it.** None is under the GPL.
- **What fetches them has no TLS of its own.** It leaves the network to the curl that comes with Windows, which goes by the certificates of the system. A second TLS library in the workspace would have changed how every other program here is built.
- **GStreamer to build with comes from its own project's installer, with its hash written down.** Building it would take hours and nobody could compare the result.
- **The installer for Windows asks nothing and needs no administrator.** There is nothing worth asking, and what it changes belongs to the person who runs it.
- **"Send to Contrail" is a plain entry in the registry.** Windows 11 shows it under "Show more options". The short menu takes a signed package.
- **The level of a mirror is written into the offer, and webrtcbin does not know it.** It would hold the encoder to it, and Media Foundation's then takes the lowest level there is and refuses the picture.
- **The Flatpak has our own programs in it, and OpenH264.** GNOME's runtime has GStreamer and both versions of GTK and WebKit, and for H.264 it only has x264, which is under the GPL.
- **A display that breaks is started again, when it had been there for ten seconds.** Films go through many libraries, and any of them can end the whole program. Whoever looks at the display then sees its code again within seconds, and one that breaks right after its start stays away.

## Google Cast and AirPlay

- **Backends for other systems sit behind one interface and are switched on by a feature.** The protocol does not change for them.
- **The core runs a hub on its own sockets (`Net::run_hub`).** Every app would otherwise write the same loop, and a Cast device has news that nobody asked for.
- **`google-cast` is a system name and not a product name.** Apps match on it, and nobody sees it.
- **A Cast device's certificate is not checked.** The check needs Google's authorities and only tells a real device from a fake one, not this living room's from the neighbour's. `interop/README.md` says what that means.
- **A film that has ended is taken off a Cast device after three seconds.** The device would otherwise show its player's logo for minutes, where a Contrail display goes home.
- **Leaving a Cast device says goodbye to the device and not to its player.** Some players stop when the last sender says goodbye, and a link has to go on playing.
- **The pretend Cast device has its own code for the wire.** Two ends that share it would share its mistakes.
- **A live screen goes to a Cast device as encoded frames, and not through `Command::RtcOffer`.** Cast Streaming is no WebRTC. A WebRTC receiver in between (`str0m`) would have kept one set of calls, at the price of encrypting everything twice and of either OpenSSL or `aws-lc`, and an app with an encoder has the frames anyway.
- **A live screen is 200 ms late, as in Chromium.** The specification's 400 ms is slow for a mouse, and less leaves no time to send lost packets again.
- **Frames are thrown away until the next key frame when the network is stuck.** What is already encoded cannot be left out in the middle, and an old picture is worth less than a new start.
- **Mirrors are tested against Open Screen's own receiver, and links against ours.** Theirs has no player for links.
- **AirPlay films go into the device's queue, and `/play` is only the way back.** Apple TVs since tvOS 18 say yes to `/play` and play nothing, and televisions of other makers have never had it.
- **Pairing, the session and the queue are our own code.** The Rust crates for it are GPL or AGPL, or keep the key that is needed for devices that take everybody to themselves.
- **Property lists are read by our own reader, with limits.** A few hundred bytes from a stranger can stand for more values than there is memory, and the usual crate follows them.
- **A device that has lost its pairing gets nothing less than a code again.** It could be another device that says it is this one, and that a television takes everybody is its own claim.
- **A pairing is kept until there is a new one, or until the person lets go of it.** Deleted after the first failed proof, it would leave a device that nobody knows, which gets in at the second try. And a bad network would cost the owner the code.
- **`contrail-send` says "firewall" only when nobody came for the file.** The same error otherwise means that the device cannot play it, and in a report the two must not be mixed up.
- **For a file, `contrail-send` connects a second time when a known display shows up on the network.** The way through the relay is there sooner than the news of who is around, a connection keeps the way that it was made on, and a file can only be fetched directly.
- **UxPlay's words are kept only while no phone has connected, and never logged.** They have the name and the address of the phone in them.
- **Each AirPlay device gets a key of its own from us.** Two of them cannot find out that they know the same computer.
- **A live screen on AirPlay is `tvpipe` without FairPlay.** FairPlay exists only under the GPL and LGPL. HomeKit pairing gives a secret that current devices take in its place, and `tvpipe` is Apache-2.0, needs nothing beyond `ring`, and has been seen on real devices, which our own code would not have been.
- **AirPlay on a Contrail display is the owner's own UxPlay, as a separate program.** Nothing that receives AirPlay's video has a licence that we could use. It is off by default, a build can leave it out, and only the settings file can name the program.
- **UxPlay's pictures come through GStreamer's socket for them, and not from its window.** The display can then fade them in, lay a question or a page over them and show them on a kiosk that has no windows, and nobody has to look for a window.
- **UxPlay runs once for each cast, and not at all while somebody else casts.** It has no way of being told to stop, and a display that cannot be used should not be in the list.
- **A cast from another system belongs to the display itself in the core.** No sender has the display's ID, so none can act for it, and `status`, `stop` and `takeover` work without a change to the protocol.
- **Whether a phone is still there is read from UxPlay's connections.** Its messages are for people and change from version to version. A connection that is gone is gone in all of them.
- **AirPlay asks for a code unless the owner says otherwise.** Contrail asks before it lets somebody in, so switching something else on should not open the door to a whole network.
- **`contrail-send check` prints the last requests to an AirPlay device when something fails.** Nobody here has one, so a report has to be enough to go by.

## Roku

- **Roku plays links only.** It has no WebRTC, so it cannot show a screen.
- **All curves are done in BrightScript, Ed25519 too.** Roku's `roDSA` could sign, but X25519 and ristretto255 need the same field anyway, and code that can be run in an interpreter has test vectors.
- **A field element is ten limbs of 26 and 25 bits in LongIntegers.** Two products of such limbs add up in 64 bits with room to spare, and the bounds are written down and tested with the largest limbs there can be.
- **No LongInteger is ever shifted.** Roku documents shifts for 32 bits only. The tests stop when one happens.
- **The channel checks its own arithmetic at every start, and connects to nobody when it is wrong.** A Roku whose integers saturate or go through a Double would otherwise make weak keys without a word.
- **The keys for the next three handshakes are made while nothing happens, and half of the work for a typed code after its answer is sent.** One key exchange is an estimated 50 to 250 ms on current devices and up to 0.8 s on slow ones, and nobody should wait for one that could have been done before.
- **No second cipher suite for Roku has been proposed yet.** Someone new costs three key exchanges and a signature check, which is an estimated 0.2 to 3.5 seconds, and with a typed code 0.3 to 5.5. That is more than the three seconds at which a proposal was to be written, but only for a device five times slower than an Express 4K+, and each step has ten. Roku has nothing built in that agrees on a key, so a suite without this arithmetic could have no forward secrecy, and typed codes would gain nothing from it. "Check this Roku" on a slow device decides. If it is too slow, the first thing to try is Roku's own `roDSA` for the signature check, which leaves the protocol as it is.
- **The engine does no input or output.** It is told what happened and says what to do, so the conformance suite can drive it in Node, where there is no Roku.
- **A Roku before OS 16 is found on its own network only.** It has no `roWebSocket`, and `roStreamSocket` speaks no TLS. The link in its QR code has an address and no site.
- **A certificate that a relay made itself is accepted on private addresses only.** A Roku cannot pin one, and the channel inside is encrypted from end to end. The relay learns no more than any relay does.
- **It never shows a number for approval.** Every Roku has a remote.
- **The question whether to let someone in takes the keyboard off the screen.** Roku draws its keyboard in front of everything, and a question that nobody sees would be answered with the next letter. It takes no key until there has been none for a moment, and what was typed is kept.
- **The code is shown over a cast after any key that the player has no use for, at the top right.** The foot of the picture belongs to subtitles and to the bar of the player. The key with the star is Roku's, and OK and the arrows to the sides are the player's.
- **A video that has begun is never told to play, only to resume.** On a Roku, "play" starts from the beginning. A second order waits until the first has been carried out.
- **The addresses are looked at every second.** Without a relay the one in the QR code is the only way in, and a Roku can get it late or get another.
- **It says that it has no volume.** Roku lets no channel change it, and a slider that does nothing is worse than none.
- **Forty devices are remembered, and the one not seen for longest makes room.** The registry of a channel holds 32 KB.
- **The sky is nineteen pictures of the real one, and an aircraft that is drawn.** SceneGraph has no shaders, and the picture of the hour goes over into the next while nobody looks. Pictures and fonts take 1.9 MB of the 4 that Roku allows.
- **The QR code has square corners with their tips cut, and a grey line between its rows.** The rounder drawing of the Linux home screen is missed by some readers: OpenCV finds none of them, and ZXing misses one in eight when a module has two pixels.
- **A PNG writer of its own draws the QR code.** SceneGraph shows pictures from files and has no canvas, and four grey levels without compression need a hundred lines.
- **The home screen moves by a few pixels every minute.** Some televisions remember what stands still, and Roku lets no channel touch the screensaver.
- **It is no screensaver itself.** A screensaver on a Roku gets no keys, so it could not ask whether to let someone in.
- **The arithmetic is replaced in the conformance run and in no other.** A key exchange takes the interpreter a third of a second, the suite makes hundreds of them, and it measures time. The vectors and the casts in the simulator use the real one.

## Project

- **What is handed to others is built with `core/without-paths.sh`.** Rust writes the path of every source into a program, which is the home folder of whoever built it, and gives another file on every machine. Cargo has a setting for that which is not stable yet. The packages refuse a program that still has such a path in it.
- **Actions by others are named by their commit, and CI fails for one that is not.** Whoever owns a tag can move it to other code, and the job that signs the Android apps would run that code. GitHub's own actions stay on their tags, because GitHub runs the machines anyway.
- **Changed: these actions are renewed by hand, and no longer by Dependabot.** It works with branches and pull requests of its own, and this repository has `main` and nothing else. Before a release somebody looks for newer ones and puts in their commit, with the version behind it. New major versions want a closer look: the sixth of Gradle's action, for one, brings a cache that is not open source.
- **The job for two networks is skipped when nothing could be cast.** Many of GitHub's computers cannot meet without a TURN server, and a green job said that they had.
