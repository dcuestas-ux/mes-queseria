# Prepara PostgreSQL para el MES:
#   · crea el usuario "mes_app" (el que usa el MES; no es administrador)
#   · crea las bases "mes_pruebas" y "mes" (la "real") con sus tablas
#   · guarda la clave de mes_app en config\mes.local.json (no va a git)
# NO borra nada. Se puede correr varias veces: lo que ya existe no se toca.
# La clave del administrador se pide aqui, se usa solo mientras corre y no se guarda.
param(
    [int]$Puerto = 5432,
    [string]$Bin = 'C:\Program Files\PostgreSQL\17\bin',
    [string]$Config = (Join-Path $PSScriptRoot '..\config\mes.local.json'),
    [string]$Admin = 'postgres'
)
$ErrorActionPreference = 'Stop'
$psql = Join-Path $Bin 'psql.exe'
if (-not (Test-Path $psql)) { Write-Host "No encuentro psql en $Bin. Instala PostgreSQL o indica la carpeta con -Bin."; exit 1 }

# Ejecuta SQL (por la entrada estandar, para que ninguna clave quede en la linea de comandos)
function Invoke-Sql([string]$Usuario, [string]$Clave, [string]$Base, [string]$Sql) {
    $env:PGPASSWORD = $Clave
    $salida = $Sql | & $psql -X -w -q -A -t -v ON_ERROR_STOP=1 -h 127.0.0.1 -p $Puerto -U $Usuario -d $Base -f -
    $codigo = $LASTEXITCODE
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    if ($codigo -ne 0) { throw "PostgreSQL rechazo la operacion en la base '$Base' (usuario $Usuario). El motivo esta arriba." }
    return ($salida | Out-String).Trim()
}

$env:PGCLIENTENCODING = 'UTF8'
$env:PGCONNECT_TIMEOUT = '10'

$claveAdmin = $env:MES_PG_ADMIN_CLAVE        # solo la usan las pruebas automaticas
if (-not $claveAdmin) {
    Write-Host 'Escribe la clave del usuario "postgres": la que pusiste al instalar PostgreSQL.'
    Write-Host '(No se ve mientras la escribes. No se guarda en ningun archivo.)'
    $segura = Read-Host 'Clave' -AsSecureString
    $puntero = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($segura)
    try { $claveAdmin = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($puntero) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($puntero) }
}

try {
    Invoke-Sql $Admin $claveAdmin 'postgres' 'SELECT 1;' | Out-Null

    # Clave del usuario del MES: se conserva la que ya exista; si no, se inventa una al azar
    if (Test-Path $Config) {
        $claveApp = (Get-Content $Config -Raw | ConvertFrom-Json).clave
    } else {
        $bytes = New-Object byte[] 24
        $azar = [Security.Cryptography.RandomNumberGenerator]::Create()
        $azar.GetBytes($bytes)
        $azar.Dispose()
        $claveApp = [Convert]::ToBase64String($bytes).Replace('+', 'A').Replace('/', 'B').Replace('=', '')
    }
    if ($claveApp -notmatch '^[A-Za-z0-9]{20,}$') { throw "La clave guardada en $Config no tiene el formato esperado." }

    if ((Invoke-Sql $Admin $claveAdmin 'postgres' "SELECT count(*) FROM pg_roles WHERE rolname = 'mes_app';") -eq '0') {
        Invoke-Sql $Admin $claveAdmin 'postgres' 'CREATE ROLE mes_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;' | Out-Null
        Write-Host 'Usuario mes_app creado.'
    }
    Invoke-Sql $Admin $claveAdmin 'postgres' "ALTER ROLE mes_app WITH LOGIN PASSWORD '$claveApp';" | Out-Null

    # La clave se guarda apenas queda puesta, para no perderla si algo falla despues
    $datos = [ordered]@{ host = '127.0.0.1'; puerto = $Puerto; usuario = 'mes_app'; clave = $claveApp
                         bases = [ordered]@{ pruebas = 'mes_pruebas'; real = 'mes' } }
    $carpeta = Split-Path -Parent $Config
    if (-not (Test-Path $carpeta)) { New-Item -ItemType Directory -Path $carpeta | Out-Null }
    [IO.File]::WriteAllText([IO.Path]::GetFullPath($Config), ($datos | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

    foreach ($b in @(@{ base = 'mes_pruebas'; entorno = 'pruebas' }, @{ base = 'mes'; entorno = 'real' })) {
        $base = $b.base
        if ((Invoke-Sql $Admin $claveAdmin 'postgres' "SELECT count(*) FROM pg_database WHERE datname = '$base';") -eq '0') {
            Invoke-Sql $Admin $claveAdmin 'postgres' "CREATE DATABASE $base ENCODING 'UTF8' TEMPLATE template0;" | Out-Null
            Write-Host "Base $base creada."
        }
        if ((Invoke-Sql $Admin $claveAdmin $base "SELECT to_regclass('mes.esquema_version') IS NULL;") -eq 't') {
            # Todo o nada: si una sola linea falla, no queda una base a medias
            $argumentos = @('-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', "$Puerto", '-U', $Admin, '-d', $base,
                            '--single-transaction', '-f', (Join-Path $PSScriptRoot 'esquema.sql'),
                            '-c', "INSERT INTO mes.entorno (nombre) VALUES ('$($b.entorno)');")
            if ($b.entorno -eq 'pruebas') { $argumentos += @('-f', (Join-Path $PSScriptRoot 'usuarios_prueba.sql')) }
            $env:PGPASSWORD = $claveAdmin
            & $psql @argumentos | Out-Null
            $codigo = $LASTEXITCODE
            Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
            if ($codigo -ne 0) { throw "No se pudieron crear las tablas en '$base'. No quedo nada a medias." }
            Write-Host "Tablas creadas en $base."
        } else {
            Write-Host "La base $base ya tenia sus tablas: no se toca."
        }
        # Actualizaciones numeradas: cada una se aplica una sola vez y entera, sin tocar los datos que ya hay
        $version = [int](Invoke-Sql $Admin $claveAdmin $base 'SELECT max(version) FROM mes.esquema_version;')
        foreach ($m in (Get-ChildItem (Join-Path $PSScriptRoot 'migraciones') -Filter '*.sql' | Sort-Object Name)) {
            $numero = [int]($m.BaseName.Split('_')[0])
            if ($numero -le $version) { continue }
            $env:PGPASSWORD = $claveAdmin
            & $psql -X -w -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p $Puerto -U $Admin -d $base --single-transaction -f $m.FullName | Out-Null
            $codigo = $LASTEXITCODE
            Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
            if ($codigo -ne 0) { throw "No se pudo aplicar la actualizacion $numero en '$base'. No quedo a medias." }
            Write-Host "Base $base actualizada a la version $numero."
        }
        Invoke-Sql $Admin $claveAdmin 'postgres' "REVOKE CONNECT, TEMPORARY ON DATABASE $base FROM PUBLIC; GRANT CONNECT ON DATABASE $base TO mes_app;" | Out-Null
        # Comprobacion: el usuario del MES entra y ve de que base se trata
        $visto = Invoke-Sql 'mes_app' $claveApp $base 'SELECT nombre FROM mes.entorno;'
        if ($visto -ne $b.entorno) { throw "La base $base dice ser '$visto' y debia ser '$($b.entorno)'." }
        Write-Host "Comprobado: el MES entra a $base (entorno: $visto)."
    }
    Write-Host ''
    Write-Host 'Listo. La clave del usuario del MES quedo en config\mes.local.json (no la compartas).'
    exit 0
} catch {
    Write-Host ''
    Write-Host "No se completo: $($_.Exception.Message)"
    exit 1
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    $claveAdmin = $null
}
