<img src="public/icon.svg" alt="" width="72">

# Filamentool

![Filamentool showing four loaded toolheads](docs/screenshot.png)

A simple 3D Printer filament to printer toolhead mapping tool.

This was built because Prusa (whom I love) did a poor job of how you can maintain mappings of what is on your printer to your slicer and vice versa. 

This is not a filament inventory manager. It does not track how much you have printed or remaining material. It does not talk back to any printer interface. It is a glorified spreadsheet for tracking filament currently loaded on your 3d printer through manual logging.

It could be a potential helpful tool in general but I got sick of writing on a piece of paper which filament I loaded into what tool because I kept forgetting when I changed them.

## Docker Compose

```yaml
services:
  filamentool:
    image: ghcr.io/your-github-owner/your-repository:latest
    container_name: filamentool
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      PUID: "1000"
      PGID: "1000"
    volumes:
      - ./data:/data
```

Replace the image name with your repository. Set `PUID` and `PGID` to your host
user and group IDs; `./data` is the host directory for persistent data.

## Disclaimer

There is no authentication or users for this. Anyone who can reach the app can
read, change, or delete its data because Oh No! They might know what filament you have! But honestly put it behind a reverse proxy and don't dangle it out there.

I absolutely used AI to build this.