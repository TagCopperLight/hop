mod client;
mod config;

use std::io::Write;
use std::path::PathBuf;

use anyhow::{Result, bail};
use clap::{Args, Parser, Subcommand};
use hop_api::keys::generate_key;
use hop_api::{
    CreateTask, MirroredItem, Project, Recurrence, Task, TaskStatus, UpdateProject, UpdateTask,
    ViewKind, resolve_date,
};
use uuid::Uuid;

use crate::client::Client;
use crate::config::CliConfig;

#[derive(Parser)]
#[command(name = "hop", about = "Personal task client")]
struct Cli {
    #[arg(long, global = true)]
    config: Option<PathBuf>,
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Add {
        title: String,
        #[arg(short, long)]
        project: Option<String>,
        #[arg(short, long)]
        body: Option<String>,
        #[arg(long)]
        due: Option<String>,
        #[arg(long)]
        wait: Option<String>,
        #[arg(long)]
        every: Option<Recurrence>,
        #[arg(long)]
        icebox: bool,
        #[arg(long = "after")]
        depends_on: Vec<Uuid>,
    },
    Ready(ViewArgs),
    Inbox {
        #[arg(long)]
        watch: bool,
    },
    Due(ViewArgs),
    Waiting(ViewArgs),
    Blocked(ViewArgs),
    Icebox(ViewArgs),
    Show {
        id: Uuid,
    },
    Done {
        id: Uuid,
    },
    Reopen {
        id: Uuid,
    },
    Edit {
        id: Uuid,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        body: Option<String>,
        #[arg(long)]
        clear_body: bool,
        #[arg(short, long)]
        project: Option<String>,
        #[arg(long)]
        clear_project: bool,
        #[arg(long)]
        due: Option<String>,
        #[arg(long)]
        clear_due: bool,
        #[arg(long)]
        wait: Option<String>,
        #[arg(long)]
        clear_wait: bool,
        #[arg(long)]
        every: Option<Recurrence>,
        #[arg(long)]
        clear_every: bool,
        #[arg(long)]
        status: Option<TaskStatus>,
    },
    Rm {
        id: Uuid,
    },
    Dep {
        #[command(subcommand)]
        action: DepCommand,
    },
    Projects {
        #[arg(long)]
        archived: bool,
    },
    Mirrors {
        #[arg(short, long)]
        project: Option<String>,
    },
    Project {
        #[command(subcommand)]
        action: ProjectCommand,
    },
    Keygen {
        path: PathBuf,
    },
}

#[derive(Args)]
struct ViewArgs {
    #[arg(short, long)]
    project: Option<String>,
    #[arg(long)]
    watch: bool,
}

#[derive(Subcommand)]
enum DepCommand {
    Add { id: Uuid, blocker_id: Uuid },
    Rm { id: Uuid, blocker_id: Uuid },
}

#[derive(Subcommand)]
enum ProjectCommand {
    Add { path: String },
    Archive { path: String },
    Unarchive { path: String },
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    if let Command::Keygen { path } = &cli.command {
        let key = generate_key(path)?;
        println!("{}", key.public_key().to_openssh()?);
        return Ok(());
    }

    let config_path = match cli.config {
        Some(p) => p,
        None => CliConfig::default_path()?,
    };
    let cfg = CliConfig::load(&config_path)?;
    let client = Client::from_config(&cfg)?;

    match cli.command {
        Command::Add {
            title,
            project,
            body,
            due,
            wait,
            every,
            icebox,
            depends_on,
        } => {
            let task = client.create_task(&CreateTask {
                id: None,
                title,
                body,
                status: icebox.then_some(TaskStatus::Icebox),
                project,
                due: resolve_local_date(due)?,
                wait_until: resolve_local_date(wait)?,
                recurrence: every,
                depends_on,
            })?;
            print_task(&task, cli.json)?;
        }
        Command::Ready(args) => show_view(&client, ViewKind::Ready, &args, cli.json)?,
        Command::Inbox { watch } => {
            let args = ViewArgs {
                project: None,
                watch,
            };
            show_view(&client, ViewKind::Inbox, &args, cli.json)?;
        }
        Command::Due(args) => show_view(&client, ViewKind::Due, &args, cli.json)?,
        Command::Waiting(args) => show_view(&client, ViewKind::Waiting, &args, cli.json)?,
        Command::Blocked(args) => show_view(&client, ViewKind::Blocked, &args, cli.json)?,
        Command::Icebox(args) => show_view(&client, ViewKind::Icebox, &args, cli.json)?,
        Command::Show { id } => {
            let task = client.get_task(id)?;
            print_task(&task, cli.json)?;
        }
        Command::Done { id } => {
            let res = client.complete_task(id)?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!("done: {} {}", res.task.id, res.task.title);
                if let Some(next) = res.next_occurrence {
                    println!(
                        "next: {} {} (due {})",
                        next.id,
                        next.title,
                        next.due.as_deref().unwrap_or("-")
                    );
                }
            }
        }
        Command::Reopen { id } => {
            let task = client.reopen_task(id)?;
            print_task(&task, cli.json)?;
        }
        Command::Edit {
            id,
            title,
            body,
            clear_body,
            project,
            clear_project,
            due,
            clear_due,
            wait,
            clear_wait,
            every,
            clear_every,
            status,
        } => {
            let patch = UpdateTask {
                title,
                body: if clear_body {
                    Some(None)
                } else {
                    body.map(Some)
                },
                status,
                project: if clear_project {
                    Some(None)
                } else {
                    project.map(Some)
                },
                due: if clear_due {
                    Some(None)
                } else {
                    resolve_local_date(due)?.map(Some)
                },
                wait_until: if clear_wait {
                    Some(None)
                } else {
                    resolve_local_date(wait)?.map(Some)
                },
                recurrence: if clear_every {
                    Some(None)
                } else {
                    every.map(Some)
                },
            };
            let task = client.update_task(id, &patch)?;
            print_task(&task, cli.json)?;
        }
        Command::Rm { id } => {
            client.delete_task(id)?;
            if cli.json {
                println!("{{\"deleted\":\"{id}\"}}");
            } else {
                println!("deleted {id}");
            }
        }
        Command::Dep { action } => match action {
            DepCommand::Add { id, blocker_id } => {
                client.add_dependency(id, blocker_id)?;
                if cli.json {
                    println!("{{\"task_id\":\"{id}\",\"blocker_id\":\"{blocker_id}\"}}");
                } else {
                    println!("{id} now depends on {blocker_id}");
                }
            }
            DepCommand::Rm { id, blocker_id } => {
                client.remove_dependency(id, blocker_id)?;
                if cli.json {
                    println!("{{\"task_id\":\"{id}\",\"removed_blocker_id\":\"{blocker_id}\"}}");
                } else {
                    println!("{id} no longer depends on {blocker_id}");
                }
            }
        },
        Command::Projects { archived } => {
            let projects = client.list_projects(archived)?;
            print_projects(&projects, cli.json)?;
        }
        Command::Mirrors { project } => {
            let items = client.list_mirrors(project.as_deref())?;
            print_mirrors(&items, cli.json)?;
        }
        Command::Project { action } => match action {
            ProjectCommand::Add { path } => {
                let project = client.create_project(&path)?;
                print_project(&project, cli.json)?;
            }
            ProjectCommand::Archive { path } => {
                let project = find_project(&client, &path, true)?;
                let updated = client.update_project(
                    project.id,
                    &UpdateProject {
                        path: None,
                        archived: Some(true),
                    },
                )?;
                print_project(&updated, cli.json)?;
            }
            ProjectCommand::Unarchive { path } => {
                let project = find_project(&client, &path, true)?;
                let updated = client.update_project(
                    project.id,
                    &UpdateProject {
                        path: None,
                        archived: Some(false),
                    },
                )?;
                print_project(&updated, cli.json)?;
            }
        },
        Command::Keygen { .. } => unreachable!(),
    }
    Ok(())
}

fn resolve_local_date(raw: Option<String>) -> Result<Option<String>> {
    let today = jiff::ZonedDateTime::now().date();
    raw.map(|raw| Ok(resolve_date(&raw, today)?.to_string()))
        .transpose()
}

fn show_view(client: &Client, view: ViewKind, args: &ViewArgs, json: bool) -> Result<()> {
    let project = args.project.as_deref();
    if !args.watch {
        return print_tasks(&client.list_tasks(view, project)?, json);
    }
    let events = client.events()?;
    loop {
        let tasks = client.list_tasks(view, project)?;
        if json {
            println!("{}", serde_json::to_string(&tasks)?);
        } else {
            print!("\x1b[2J\x1b[H");
            print_tasks(&tasks, false)?;
        }
        std::io::stdout().flush()?;
        events.next_change()?;
    }
}

fn find_project(client: &Client, path: &str, include_archived: bool) -> Result<Project> {
    let projects = client.list_projects(include_archived)?;
    match projects.into_iter().find(|p| p.path == path) {
        Some(project) => Ok(project),
        None => bail!("project {path:?} not found"),
    }
}

fn print_tasks(tasks: &[Task], json: bool) -> Result<()> {
    if json {
        println!("{}", serde_json::to_string_pretty(tasks)?);
        return Ok(());
    }
    for task in tasks {
        let mut meta = Vec::new();
        if let Some(proj) = &task.project_path {
            meta.push(proj.clone());
        }
        if let Some(due) = &task.due {
            meta.push(format!("due:{due}"));
        }
        if let Some(wait) = &task.wait_until {
            meta.push(format!("wait:{wait}"));
        }
        if let Some(rec) = &task.recurrence {
            meta.push(format!("every:{rec}"));
        }
        if !task.blocked_by.is_empty() {
            meta.push(format!("blocked:{}", task.blocked_by.len()));
        }
        if meta.is_empty() {
            println!("{}  {}", task.id, task.title);
        } else {
            println!("{}  {}  [{}]", task.id, task.title, meta.join(" "));
        }
    }
    Ok(())
}

fn print_task(task: &Task, json: bool) -> Result<()> {
    if json {
        println!("{}", serde_json::to_string_pretty(task)?);
        return Ok(());
    }
    println!("{}  {}", task.id, task.title);
    println!("status: {}", task.status);
    if let Some(proj) = &task.project_path {
        println!("project: {proj}");
    }
    if let Some(due) = &task.due {
        println!("due: {due}");
    }
    if let Some(wait) = &task.wait_until {
        println!("wait_until: {wait}");
    }
    if let Some(rec) = &task.recurrence {
        println!("recurrence: {rec}");
    }
    if !task.depends_on.is_empty() {
        let ids: Vec<String> = task.depends_on.iter().map(Uuid::to_string).collect();
        println!("depends_on: {}", ids.join(", "));
    }
    if let Some(body) = &task.body {
        println!("\n{body}");
    }
    Ok(())
}

fn print_projects(projects: &[Project], json: bool) -> Result<()> {
    if json {
        println!("{}", serde_json::to_string_pretty(projects)?);
        return Ok(());
    }
    for project in projects {
        if project.archived {
            println!("{}  (archived)", project.path);
        } else {
            println!("{}", project.path);
        }
    }
    Ok(())
}

fn print_project(project: &Project, json: bool) -> Result<()> {
    if json {
        println!("{}", serde_json::to_string_pretty(project)?);
        return Ok(());
    }
    println!("{}  {}", project.id, project.path);
    Ok(())
}

fn print_mirrors(items: &[MirroredItem], json: bool) -> Result<()> {
    if json {
        println!("{}", serde_json::to_string_pretty(items)?);
        return Ok(());
    }
    for item in items {
        let proj = item
            .project_path
            .as_deref()
            .map(|p| format!(" [{p}]"))
            .unwrap_or_default();
        println!(
            "{}#{}  {}{}  {}",
            item.repo, item.number, item.title, proj, item.url
        );
    }
    Ok(())
}
