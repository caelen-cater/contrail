//! A stand-in for a panel with a tray, for tests. It writes down what the icon says, and
//! presses what it is told to: `press Stop sharing to Kitchen TV`, or `activate` for the
//! icon itself.

#[cfg(target_os = "linux")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    linux::run().await
}

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::Duration;

    use anyhow::Context;
    use serde_json::{Value, json};
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::sync::Mutex;
    use zbus::message::Header;
    use zbus::wire::{ObjectPath, OwnedVariant, Structure, Variant};
    use zbus::{Connection, Proxy, interface};

    const MENU: &str = "com.canonical.dbusmenu";
    const ITEM: &str = "org.kde.StatusNotifierItem";

    type Item = Arc<Mutex<Option<String>>>;

    struct Watcher(Item);

    #[interface(name = "org.kde.StatusNotifierWatcher")]
    impl Watcher {
        async fn register_status_notifier_item(
            &self,
            #[zbus(header)] header: Header<'_>,
            _service: String,
        ) {
            *self.0.lock().await = header.sender().map(|name| name.to_string());
        }

        fn register_status_notifier_host(&self, _service: String) {}

        #[zbus(property)]
        fn is_status_notifier_host_registered(&self) -> bool {
            true
        }

        #[zbus(property)]
        fn protocol_version(&self) -> i32 {
            0
        }

        #[zbus(property)]
        fn registered_status_notifier_items(&self) -> Vec<String> {
            Vec::new()
        }
    }

    pub async fn run() -> anyhow::Result<()> {
        let item = Item::default();
        let connection = zbus::connection::Builder::session()
            .serve_at("/StatusNotifierWatcher", Watcher(item.clone()))
            .name("org.kde.StatusNotifierWatcher")
            .build()
            .await?;
        println!("{}", json!({ "ready": true }));
        let mut lines = BufReader::new(tokio::io::stdin()).lines();
        let mut last = Value::Null;
        loop {
            tokio::select! {
                line = lines.next_line() => {
                    let Some(line) = line? else { return Ok(()) };
                    if let Err(error) = act(&connection, &item, &line).await {
                        println!("{}", json!({ "error": format!("{error:#}") }));
                    }
                }
                () = tokio::time::sleep(Duration::from_millis(200)) => {
                    let Some(name) = item.lock().await.clone() else { continue };
                    if let Ok(now) = look(&connection, &name).await && now != last {
                        println!("{now}");
                        last = now;
                    }
                }
            }
        }
    }

    async fn proxy<'a>(
        connection: &Connection,
        name: &str,
        path: &str,
        interface: &'static str,
    ) -> zbus::Result<Proxy<'a>> {
        Proxy::new(connection, name.to_owned(), path.to_owned(), interface).await
    }

    async fn look(connection: &Connection, name: &str) -> anyhow::Result<Value> {
        let item = proxy(connection, name, "/StatusNotifierItem", ITEM).await?;
        let title: String = item.get_property("Title").await?;
        let icon: String = item.get_property("IconName").await?;
        let menu = entries(connection, name).await?;
        let labels: Vec<&String> = menu.iter().map(|(label, _)| label).collect();
        Ok(json!({ "title": title, "icon": icon, "menu": labels }))
    }

    async fn act(connection: &Connection, item: &Item, line: &str) -> anyhow::Result<()> {
        let name = item.lock().await.clone().context("there is no icon")?;
        if line == "activate" {
            let item = proxy(connection, &name, "/StatusNotifierItem", ITEM).await?;
            item.call_method("Activate", &(0i32, 0i32)).await?;
            return Ok(());
        }
        let label = line.strip_prefix("press ").context("not a command")?;
        let menu = entries(connection, &name).await?;
        let (_, id) = menu
            .iter()
            .find(|(entry, _)| entry == label)
            .context("no such entry")?;
        let place = place(connection, &name).await?;
        let menu = proxy(connection, &name, &place, MENU).await?;
        menu.call_method("Event", &(*id, "clicked", Variant::from(0i32), 0u32))
            .await?;
        Ok(())
    }

    async fn place(connection: &Connection, name: &str) -> anyhow::Result<String> {
        let item = proxy(connection, name, "/StatusNotifierItem", ITEM).await?;
        let place: ObjectPath<'_> = item
            .get_property::<zbus::wire::OwnedObjectPath>("Menu")
            .await?
            .into();
        Ok(place.to_string())
    }

    /// Everything in the menu that can be pressed, those further in included.
    async fn entries(connection: &Connection, name: &str) -> anyhow::Result<Vec<(String, i32)>> {
        type Layout = (u32, (i32, HashMap<String, OwnedVariant>, Vec<OwnedVariant>));
        let place = place(connection, name).await?;
        let menu = proxy(connection, name, &place, MENU).await?;
        let answer = menu
            .call_method("GetLayout", &(0i32, -1i32, Vec::<String>::new()))
            .await?;
        let (_, (_, _, children)): Layout = answer.body().deserialize()?;
        let mut found = Vec::new();
        for child in &children {
            gather(child, &mut found);
        }
        Ok(found)
    }

    fn gather(entry: &Variant<'_>, found: &mut Vec<(String, i32)>) {
        let Ok(entry) = entry.downcast_ref::<Structure<'_>>() else {
            return;
        };
        let [id, about, children] = entry.fields() else {
            return;
        };
        if let (Ok(id), Ok(about)) = (
            id.downcast_ref::<i32>(),
            about.downcast_ref::<zbus::wire::Dict<'_, '_>>(),
        ) && let Ok(Some(label)) = about.get::<&str, &str>(&"label")
        {
            found.push((label.replace("__", "_"), id));
        }
        if let Ok(children) = children.downcast_ref::<zbus::wire::Array<'_>>() {
            for child in children.iter() {
                match child.downcast_ref::<Variant<'_>>() {
                    Ok(inner) => gather(&inner, found),
                    Err(_) => gather(child, found),
                }
            }
        }
    }
}
