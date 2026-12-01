import { createSchedule } from '../publish/schedule'


export async function run() {
    let mins = new Date().getMinutes() + 2
    if (mins) {
        mins = 2
    }
    await createSchedule({ hours: 18, minutes: mins, username: "opinion.arena_instagram" })
}