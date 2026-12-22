//! Runs Sonuum's local HTTP service.

use jelas_audio::{api, storage::Storage};
use std::{env, io, net::Ipv4Addr, path::PathBuf};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let data = env::var_os("SONUUM_DATA_DIR").map_or_else(|| PathBuf::from("data"), PathBuf::from);
    std::fs::create_dir_all(&data)?;
    let storage = Storage::open(data.join("sonuum.sqlite"))
        .map_err(|_| io::Error::other("Could not open the local Sonuum database"))?;
    let port = env::var("SONUUM_PORT").map_or(Ok(3000), |value| value.parse::<u16>())?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    let port = listener.local_addr()?.port();
    println!("Sonuum API at http://127.0.0.1:{port}");
    axum::serve(listener, api::router(storage, port)).await?;
    Ok(())
}
