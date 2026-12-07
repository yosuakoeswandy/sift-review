# Deploying Sift on Azure

`docs/deploy.md` on Azure, as commands to paste: one virtual machine running Ubuntu 24.04 and Docker, a managed data disk for Sift's data, and Caddy in front for HTTPS. Read `docs/deploy.md` for what each step is for, every setting, limits, and what to do when Sift does not start.

Why a virtual machine: Sift's database needs a disk that behaves like a local one, and each run's agent needs a kernel with Landlock (Linux 6.12 or newer). A managed disk and Ubuntu 24.04's Azure kernel give both. Container Apps and App Service offer only a file share (Azure Files) as persistent storage, which SQLite cannot lock safely, so they do not fit. AKS fits with one replica and an Azure Disk volume, if its node image's kernel is new enough; this guide does not cover it.

You need the Azure CLI signed in (`az login`) to a subscription where you may create a resource group, and, on your own machine, a clone of the repository with Node 24 and pnpm.

## 1. Create the machine

On your own machine. `DNS` must be unique in its region; it becomes the address.

```
RG=sift
LOCATION=westeurope
VM=sift
DNS=sift-yourteam

az group create --name $RG --location $LOCATION
az vm create --resource-group $RG --name $VM \
  --image Canonical:ubuntu-24_04-lts:server:latest \
  --size Standard_B2s \
  --admin-username azureuser --generate-ssh-keys \
  --public-ip-sku Standard --public-ip-address-dns-name $DNS \
  --data-disk-sizes-gb 32 \
  --nsg-rule SSH
az vm open-port --resource-group $RG --name $VM --port 80,443 --priority 900

HOST=$DNS.$LOCATION.cloudapp.azure.com
echo "Sift will be at https://$HOST"
```

`Standard_B2s` has 2 CPUs and 4 GB of memory, which is enough to build the image and run Sift for a team. `--nsg-rule SSH` opens port 22 to every address; narrow it to yours in the network security group if you can.

## 2. Prepare it

```
ssh azureuser@$HOST
```

On the machine, bring it up to date and restart it, so that it runs its current kernel:

```
sudo apt-get update && sudo apt-get -y full-upgrade
sudo reboot
```

Connect again, and check the kernel:

```
uname -r                       # 6.12 or newer
cat /sys/kernel/security/lsm   # names landlock
```

Format the data disk and mount it. The first data disk of a machine of this size is `/dev/disk/azure/scsi1/lun0`; check with `lsblk` that it is the empty 32 GB disk before you format it.

```
lsblk
DISK=/dev/disk/azure/scsi1/lun0
sudo mkfs.ext4 -L sift-data $DISK
sudo mkdir -p /mnt/sift
echo 'LABEL=sift-data /mnt/sift ext4 defaults,nofail 0 2' | sudo tee -a /etc/fstab
sudo mount /mnt/sift

# Sift's data directory, owned by the image's user (uid 1000) alone.
sudo mkdir -p /mnt/sift/data
sudo chown 1000:1000 /mnt/sift/data
sudo chmod 700 /mnt/sift/data
```

Install Docker, git and Caddy:

```
sudo apt-get install -y docker.io git caddy
```

## 3. Build the image

```
git clone https://github.com/yosuakoeswandy/sift-review.git
cd sift-review
sudo docker build -t sift .
cd
```

## 4. Create the GitHub App and the settings

On your own machine, in a clone of the repository:

```
pnpm install
pnpm github-app --url https://$HOST --org your-organization
```

Press the button on the page it opens, name the App on GitHub, and install it on the repositories Sift should see. Then add to `local/sift.env`:

```
SIFT_ALLOWED_ORGS=your-organization
ANTHROPIC_API_KEY=sk-ant-…
```

`SIFT_PUBLIC_URL` is already in the file. Copy it to the machine:

```
scp local/sift.env azureuser@$HOST:sift.env
ssh azureuser@$HOST chmod 600 sift.env
```

## 5. Start Sift and check the boundary

On the machine:

```
sudo docker run -d --name sift --restart unless-stopped \
  -p 127.0.0.1:7438:7438 -v /mnt/sift/data:/data --env-file sift.env sift
sudo docker logs sift
```

The first line is `sift.started` with `"boundary":"landlock"`. Then:

```
sudo docker run --rm --entrypoint node sift /app/scripts/boundary/attempts.ts shell
```

It must end with `… attempts refused, 0 wrong`.

## 6. HTTPS

On the machine, with the address of step 1 in place of the example:

```
sudo tee /etc/caddy/Caddyfile <<'CADDY'
sift-yourteam.westeurope.cloudapp.azure.com {
    reverse_proxy 127.0.0.1:7438
}
CADDY
sudo systemctl reload caddy
```

Caddy gets a certificate for the address by itself and renews it. Open `https://sift-yourteam.westeurope.cloudapp.azure.com` and sign in with GitHub.

To use a name of your own, point a CNAME at the address above, put your name in the Caddyfile and in `SIFT_PUBLIC_URL`, change the App's callback address on GitHub to `https://<your name>/auth/callback`, and start Sift again.

## Back up

On the machine, while Sift runs:

```
sudo docker exec sift sift backup - > sift-backup-$(date +%F).db
chmod 600 sift-backup-*.db
```

Copy the file off the machine (`scp azureuser@$HOST:'sift-backup-*.db' .`), and keep `sift.env` with it. To do it every night at 02:00, as root's cron job:

```
echo '0 2 * * * root docker exec sift sift backup - > /mnt/sift/backup-$(date +\%F).db' | sudo tee /etc/cron.d/sift-backup
```

That keeps every night's file on the data disk; copy them elsewhere and delete old ones as you see fit.

Restore, into a data directory Sift is not running on (a new machine set up as above, before step 5's `docker run`; or this one after `sudo docker stop sift`, with `restore --replace -`):

```
sudo docker run --rm -i -v /mnt/sift/data:/data sift restore - < sift-backup-2026-12-07.db
```

## Update

On the machine:

```
cd sift-review && git pull && sudo docker build -t sift . && cd
sudo docker exec sift sift backup - > sift-backup-before-update.db
sudo docker stop -t 30 sift && sudo docker rm sift
sudo docker run -d --name sift --restart unless-stopped \
  -p 127.0.0.1:7438:7438 -v /mnt/sift/data:/data --env-file sift.env sift
```

A run in progress is stopped and marked as interrupted. After a kernel update, run the check of step 5 again.

## Remove everything

On your own machine:

```
az group delete --name $RG
```

That deletes the machine, both disks with Sift's data, and the address. Then delete the GitHub App on GitHub, revoke the API key in the Claude Console, and delete your copies of `sift.env` and the backups.
